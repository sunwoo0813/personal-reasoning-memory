import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {prepareRelationInput,runRelationGraph} from '../lib/relation-agent.js';

const first='처음에는 실시간 제보만 보여주자고 생각했어.';
const next='실시간 제보가 비는 시간대가 있어. 제보만 쓰자는 안을 접고 시간대별 예상 혼잡도를 보여주자.';
const events=[first,next].map((question,i)=>({id:'ev'+i,event_type:'llm_exchange',event_contents:{content_jsonb:{question}}}));
const episodes=events.map((event,i)=>({sequence:i+1,title:'혼잡도 지도',reasoning_objects:[{
 id:'obj'+i,type:i?'decision':'hypothesis',speaker:'user',text:i?'시간대별 예상 혼잡도 사용':'실시간 제보만 사용',
 object_evidence_links:[{id:'link'+i,event_id:event.id,field:'question',quote:i?next:first}]
}]}));
const valid={from:'R2',to:'R1',type:'REVISES',explanation:'제보 공백을 확인한 뒤 시간대별 예상 혼잡도로 변경했다.',evidence_id:'E2'};

test('relation graph corrects invalid direction, preserves exact evidence, and resumes without another model call',async()=>{
 const input=prepareRelationInput(episodes,events,'gpt-5-mini');
 const attempts=[],usage=[];
 const result=await runRelationGraph(input,{
  call:async options=>{
   attempts.push(options);
   return {result:{relations:[attempts.length===1?{...valid,from:'R1',to:'R2'}:valid]},usage:{total_tokens:22}};
  },
  onUsage:value=>usage.push(value)
 });
 assert.equal(attempts.length,2);
 assert.equal(attempts[0].model,'gpt-5-mini');
 assert.match(attempts[1].instructions,/Correct the prior validation failure/);
 assert.equal(usage.length,2);
 assert.deepEqual(result.candidates,[{from_id:'obj1',to_id:'obj0',type:'REVISES',explanation:valid.explanation,event_id:'ev1',field:'question',quote:next}]);
 const retried=await runRelationGraph(input,{checkpoint:result.checkpoint,call:()=>assert.fail('checkpoint should skip the model')});
 assert.deepEqual(retried.candidates,result.candidates);
 await assert.rejects(runRelationGraph({...input,inputHash:'changed'},{checkpoint:result.checkpoint}),/입력이 달라졌어요/);
});

test('relation graph accepts empty results and rejects invented evidence or duplicated contradictions',async()=>{
 const input=prepareRelationInput(episodes,events,'gpt-5-mini');
 const empty=await runRelationGraph(input,{call:async()=>({result:{relations:[]}})});
 assert.deepEqual(empty.candidates,[]);
 let calls=0;
 await assert.rejects(runRelationGraph(input,{call:async()=>{
  calls++;
  return {result:{relations:[{...valid,evidence_id:'E404'}]}};
 }}),/후보 검증에 실패/);
 assert.equal(calls,2);
 const a={...valid,type:'CONTRADICTS'}, b={...a,from:a.to,to:a.from};
 await assert.rejects(runRelationGraph(input,{call:async()=>({result:{relations:[a,b]}})}),/duplicate/);
 const short=prepareRelationInput(episodes.slice(0,1),events,'gpt-5-mini');
 const noCandidates=await runRelationGraph(short,{call:()=>assert.fail('one object cannot form a relationship')});
 assert.deepEqual(noCandidates.candidates,[]);
});

test('completed extraction enqueues a relation job; stale leases and bad candidates cannot publish',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls');
  for(const file of ['schema','analysis','summary','relations','relation-agent','relation-agent','demo-project']){
   await db.exec(readFileSync('db/'+file+'.sql','utf8').replace('create extension if not exists pgcrypto;','').replace("'synthetic-demo'",file==='demo-project'?"'gpt-5-mini'":"'synthetic-demo'"));
  }
  assert.equal((await db.query("select count(*)::int as count from analysis_relation_jobs where status='queued'")).rows[0].count,2);
  const worker='dbb60201-0000-4000-8000-000000000010',other='dbb60201-0000-4000-8000-000000000011';
  const {rows:[row]}=await db.query(`select r.id, array_agg(o.id order by o.type) as ids,
   (select i.event_id from analysis_inputs i where i.run_id=r.id limit 1) as event
   from reasoning_objects o join analysis_runs r on r.id=o.run_id group by r.id having count(*)=2`);
  const [from,to]=row.ids;
  const quote='실시간 제보는 참여가 적으면 정보가 비어.';
  await db.query("update analysis_relation_jobs set status='processing',worker_id=$2,heartbeat_at=now()-interval '11 minutes',checkpoint='{\"response\":{}}' where run_id=$1",[row.id,worker]);
  await db.query("update analysis_relation_jobs set status='complete' where run_id<>$1",[row.id]);
  const claim=(await db.query('select * from prm_claim_relations($1)',[other])).rows[0];
  assert.equal(claim.run_id,row.id);
  assert.deepEqual(claim.checkpoint,{response:{}});
  const candidate={from_id:from,to_id:to,type:'SUPPORTS',explanation:'근거 설명',event_id:row.event,field:'question',quote};
  const finish=(owner,candidates)=>db.query('select prm_finish_relations($1,$2,$3::jsonb) as count',[row.id,owner,JSON.stringify(candidates)]);
  await assert.rejects(finish(worker,[candidate]),/실행 권한/);
  await assert.rejects(finish(other,[candidate,{...candidate,quote:'없는 인용'}]),/분석 원문에 없는/);
  assert.equal((await db.query('select * from reasoning_relations')).rows.length,0);
  assert.equal((await finish(other,[candidate])).rows[0].count,1);
  const relation=(await db.query('select * from reasoning_relations')).rows[0];
  assert.equal(relation.origin,'agent');
  assert.equal(relation.support_status,'unverified');
  assert.equal((await db.query('select quote from relation_evidence_links')).rows[0].quote,quote);
  assert.equal((await db.query('select status from prm_request_relations($1)',[row.id])).rows[0].status,'complete');
  assert.equal((await db.query("select count(*)::int as count from analysis_summary_jobs where status='complete'")).rows[0].count,2);
 }finally{await db.close()}
});
