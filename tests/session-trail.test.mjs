import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {prepareTrail,synthesizeTrail} from '../lib/session-trail.js';

const ref={event_id:'event',field:'question',quote:'시간대별 예상 혼잡도를 보여주자.'};
const run={model:'gpt-5-mini',episodes:[
 {id:'ep2',sequence:2,title:'최종 결정',goal:'표시 방법 결정',reasoning_objects:[
  {id:'a',type:'decision',speaker:'user',text:ref.quote,object_evidence_links:[ref]}
 ]},
 {id:'ep1',sequence:1,title:'기존 가설',goal:'기존 방향 검토',reasoning_objects:[
  {id:'b',type:'hypothesis',speaker:'user',text:'실시간 제보를 고려했다.',object_evidence_links:[ref]}
 ]}
]};
const relation={id:'r',from_reasoning_id:'a',to_reasoning_id:'b',relation_type:'REVISES',
 explanation:'예상치 표시로 변경했다.',relation_evidence_links:[ref]};

test('Trail preserves ordered episodes and Gap provenance; AI overview cannot select a weak relation',async()=>{
 const gap={id:'g',object_id:'a',relation_id:'r',gap_type:'UNEXPLAINED_CHANGE',description:'변경 이유를 확인할 수 없다.',
  question_to_user:'왜 바꾸셨나요?',checked_sources:[ref]};
 const weak=prepareTrail({run,relations:[relation],
  reviews:[{relation_id:'r',verdict:'partial',note:'변경 이유 부족',checked_sources:[ref]}],gaps:[gap]});
 const selected=await synthesizeTrail(weak,{call:async({inputData,model})=>{
  assert.equal(model,'gpt-5-mini');
  assert.deepEqual(inputData.entries.map(item=>item.kind),['object','object']);
  return {result:{overview:['T2']}};
 }});
 assert.deepEqual(selected.content.episodes.map(item=>item.id),['ep1','ep2']);
 assert.deepEqual(selected.content.overview,['a']);
 assert.equal(selected.content.items.find(item=>item.id==='r').verdict,'partial');
 assert.deepEqual(selected.content.items.find(item=>item.id==='g').sources,[ref]);
 await assert.rejects(synthesizeTrail(weak,{call:async()=>({result:{overview:['T3']}})}),/항목을 확인/);
 const replay=await synthesizeTrail(weak,{checkpoint:selected.checkpoint,call:()=>assert.fail('must reuse checkpoint')});
 assert.deepEqual(replay,selected);
 const strong=prepareTrail({run,relations:[relation],
  reviews:[{relation_id:'r',verdict:'supported',note:'원문에 있음',checked_sources:[ref]}],gaps:[]});
 const accepted=await synthesizeTrail(strong,{call:async()=>({result:{overview:['T3']}})});
 assert.deepEqual(accepted.content.overview,['r']);
 await assert.rejects(synthesizeTrail(strong,{checkpoint:selected.checkpoint}),/입력이 달라/);
});

test('Trail review is version-scoped and survives a new verification and Trail',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls');
  for(const file of ['schema','analysis','summary','relations','relation-agent','relation-verification','session-trail','session-trail','demo-project']){
   const sql=readFileSync('db/'+file+'.sql','utf8').replace('create extension if not exists pgcrypto;','');
   await db.exec(file==='demo-project'?sql.replace("'synthetic-demo'","'gpt-5-mini'"):sql);
  }
  const {rows:[row]}=await db.query("select run_id, id from reasoning_objects where type='decision'");
  const worker='dbb60201-0000-4000-8000-000000000055';
  const request='dbb60201-0000-4000-8000-000000000056',nextRequest='dbb60201-0000-4000-8000-000000000057';
  await db.exec('set role service_role');
  await db.query("update analysis_relation_jobs set status='complete' where run_id=$1",[row.run_id]);
  async function verify(){
   await db.query('select * from prm_claim_verification($1)',[worker]);
   await db.query("select prm_finish_verification($1,$2,'[]','[]')",[row.run_id,worker]);
   return (await db.query('select completed_at::text as at from analysis_verification_jobs where run_id=$1',[row.run_id])).rows[0].at;
  }
  const content={items:[{kind:'object',id:row.id,text:'원래 결정'}],episodes:[],overview:[row.id]};
  async function makeTrail(at){
   await db.query('select * from prm_claim_trail($1)',[worker]);
   return (await db.query("select prm_finish_trail($1,$2,$3,'session-trail-v1',$4) as id",
    [row.run_id,worker,at,content])).rows[0].id;
  }
  const firstAt=await verify();
  const first=await makeTrail(firstAt);
  const review=(trail=first,id=request,kind='object',mode='corrected',note='나중에 조건을 확인했다.')=>db.query(
   'select * from prm_review_trail_item($1,$2,$3,$4,$5,$6,$7)',[row.run_id,trail,id,kind,row.id,mode,note]);
  await assert.rejects(review(first,request,'gap'),/찾을 수 없어요/);
  await assert.rejects(review(first,request,'object','corrected',''),/보완 내용을 입력/);
  const saved=(await review()).rows[0];
  assert.equal((await review()).rows[0].id,saved.id);
  await assert.rejects(review(first,request,'object','deferred','다른 내용'),/다른 내용을 저장/);
  await review(first,nextRequest,'object','accepted','');
  await db.query('select prm_request_verification($1)',[row.run_id]);
  const nextAt=await verify();
  const second=await makeTrail(nextAt);
  assert.notEqual(first,second);
  assert.equal((await db.query('select * from trail_user_reviews where trail_id=$1',[second])).rows.length,0);
  assert.equal((await db.query('select * from trail_user_reviews where trail_id=$1',[first])).rows.length,2);
  assert.deepEqual((await db.query('select content from session_trails where id=$1',[first])).rows[0].content,content);
 }finally{await db.close()}
});
