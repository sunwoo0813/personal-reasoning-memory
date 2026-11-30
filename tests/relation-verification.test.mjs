import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {prepareVerification,verifyRelations} from '../lib/relation-verification.js';

const text='실시간 제보만 보여주는 안을 접고 예상 혼잡도를 보여주기로 결정했어.';
const events=[{id:'ev',event_type:'llm_exchange',event_contents:{content_jsonb:{question:text}}}];
const ref={id:'e1',event_id:'ev',field:'question',quote:text};
const episodes=[{sequence:1,title:'지도',reasoning_objects:[
 {id:'a',type:'decision',speaker:'user',text:'예상치 채택',object_evidence_links:[ref]},
 {id:'b',type:'hypothesis',speaker:'user',text:'제보만 사용',object_evidence_links:[ref]},
 {id:'c',type:'open_question',speaker:'user',text:'예상치 비교',object_evidence_links:[ref]}
]}];
const relation={id:'r',from_reasoning_id:'a',to_reasoning_id:'b',relation_type:'REVISES',
 explanation:'이전 안을 대체함',relation_evidence_links:[ref]};
const review={relation:'R1',verdict:'partial',note:'변경은 확인되지만 이유가 적혀 있지 않다.',checked_sources:['S1']};
const gap={target:'R1:O1',type:'UNEXPLAINED_CHANGE',description:'변경 이유를 찾지 못했다.',
 question:'어떤 이유로 방식을 변경했나요?',checked_sources:['S1']};

test('verification retries if a verdict is missing, then reuses the checkpoint and exact source',async()=>{
 const context=prepareVerification(episodes,[relation],events,'gpt-5-mini');
 let calls=0;
 const result=await verifyRelations(context,{call:async({instructions})=>{
  calls++;
  if(calls===1)return {result:{reviews:[],gaps:[]}};
  assert.match(instructions,/Correct this validation error/);
  return {result:{reviews:[review],gaps:[gap,gap]}};
 }});
 assert.equal(calls,2);
 assert.equal(result.reviews[0].relation_id,'r');
 assert.equal(result.reviews[0].verdict,'partial');
 assert.equal(result.gaps.length,1);
 assert.equal(result.gaps[0].object_id,'a');
 assert.deepEqual(result.gaps[0].checked_sources,[{event_id:'ev',field:'question',quote:text}]);
 const saved=await verifyRelations(context,{checkpoint:result.checkpoint,call:()=>assert.fail('checkpoint should skip model')});
 assert.deepEqual(saved,result);
});

test('verification rejects a Gap anchored to an open question or an invented source',async()=>{
 const context=prepareVerification(episodes,[relation],events,'gpt-5-mini');
 await assert.rejects(verifyRelations(context,{call:async()=>({result:{reviews:[review],gaps:[{...gap,target:'O3'}]}})}),/non-question/);
 await assert.rejects(verifyRelations(context,{call:async()=>({result:{reviews:[{...review,checked_sources:['S99']}],gaps:[]}})}),/supplied original/);
 const noRelations=prepareVerification(episodes,[],events,'gpt-5-mini');
 const result=await verifyRelations(noRelations,{call:async()=>({result:{reviews:[],gaps:[{...gap,target:'O1'}]}})});
 assert.equal(result.gaps.length,1);
 assert.throws(()=>prepareVerification(episodes,[{...relation,relation_evidence_links:[{...ref,quote:'does not exist'}]}],events,'test'),/원문과 일치하지/);
});

test('verification work queues after relation completion and publishes statuses and gaps atomically',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls');
  for(const file of ['schema','analysis','summary','relations','relation-agent','relation-verification','relation-verification','demo-project']){
   const sql=readFileSync('db/'+file+'.sql','utf8').replace('create extension if not exists pgcrypto;','');
   await db.exec(file==='demo-project'?sql.replace("'synthetic-demo'","'gpt-5-mini'"):sql);
  }
  const {rows:[row]}=await db.query(`select r.id,array_agg(o.id order by o.type) as ids,
   (select i.event_id from analysis_inputs i where i.run_id=r.id limit 1) as event
   from reasoning_objects o join analysis_runs r on r.id=o.run_id group by r.id having count(*)=2`);
  const [decision,question]=row.ids;
  const worker='dbb60201-0000-4000-8000-000000000020',stale='dbb60201-0000-4000-8000-000000000021';
  const quote='실시간 제보는 참여가 적으면 정보가 비어.';
  await db.exec('set role service_role');
  const {rows:[{relation_id}]}=await db.query(
   "select (prm_add_manual_relation($1,$2,$3,'SUPPORTS','관계 설명',$4,'question',$5)->>'id') as relation_id",
   [row.id,decision,question,row.event,quote]);
  await db.query("update analysis_relation_jobs set status='complete' where run_id=$1",[row.id]);
  const {rows:[job]}=await db.query('select * from prm_claim_verification($1)',[worker]);
  assert.equal(job.run_id,row.id);
  const sources=[{event_id:row.event,field:'question',quote}];
  const reviews=[{relation_id,verdict:'unsupported',note:'인용문이 이 관계의 연결을 설명하지 않는다.',checked_sources:sources}];
  const gap={object_id:decision,relation_id,type:'MISSING_RATIONALE',description:'연결 이유가 확인되지 않는다.',question:'어떤 이유로 연결되나요?',checked_sources:sources};
  const finish=(owner,reviews,gaps)=>db.query(
   'select prm_finish_verification($1,$2,$3::jsonb,$4::jsonb) as count',[row.id,owner,JSON.stringify(reviews),JSON.stringify(gaps)]);
  await assert.rejects(finish(stale,reviews,[gap]),/실행 권한/);
  await assert.rejects(finish(worker,[],[gap]),/관계가 바뀌었어요/);
  await assert.rejects(finish(worker,reviews,[{...gap,object_id:question}]),/사고 요소를 확인/);
  await assert.rejects(finish(worker,reviews,[{...gap,checked_sources:[{...sources[0],quote:'원문에 없는 내용'}]}]),/원문과 일치하지/);
  assert.equal((await db.query("select support_status from reasoning_relations")).rows[0].support_status,'unverified');
  assert.equal((await finish(worker,reviews,[gap])).rows[0].count,1);
  assert.equal((await db.query("select support_status from reasoning_relations")).rows[0].support_status,'unsupported');
  assert.equal((await db.query("select verdict from relation_verifications")).rows[0].verdict,'unsupported');
  assert.deepEqual((await db.query("select checked_sources from reasoning_gaps")).rows[0].checked_sources,sources);
  assert.equal((await db.query("select prm_request_verification($1) as state",[row.id])).rows[0].state,'queued');
  assert.equal((await db.query("select count(*)::int as n from reasoning_gaps")).rows[0].n,1);
 }finally{await db.close()}
});
