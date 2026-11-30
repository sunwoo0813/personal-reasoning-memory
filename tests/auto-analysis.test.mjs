import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

test('auto analysis queues the complete nonempty snapshot exactly once for an opted-in project',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls');
  for(const file of ['schema','analysis','auto-analysis','auto-analysis']){
   await db.exec(readFileSync('db/'+file+'.sql','utf8').replace('create extension if not exists pgcrypto;',''));
  }
  const {rows:[project]}=await db.query("insert into projects(title) values('Auto analysis test') returning id,auto_analysis_enabled");
  assert.equal(project.auto_analysis_enabled,false);
  await db.exec('set role service_role');
  async function recording(withEvent=true){
   const {rows:[session]}=await db.query("insert into sessions(project_id,device_id) values($1,gen_random_uuid()) returning id,device_id",[project.id]);
   if(!withEvent)return {id:session.id,ids:[]};
   const {rows:[event]}=await db.query("select gen_random_uuid() as id");
   const at='2026-11-30T06:00:00Z';
   await db.query('select prm_store_event($1,$2::jsonb)',[session.id,JSON.stringify({
    client_event_id:event.id,device_id:session.device_id,client_seq:1,event_type:'llm_exchange',
    source:'chatgpt',started_at:at,ended_at:at,capture_status:'complete',content:{question:'검증용 질문',response:'검증용 답변'}
   })]);
   return {id:session.id,ids:[event.id]};
  }
  const close=async(session,ids=session.ids,model='gpt-5-mini')=>(await db.query(
   'select prm_close_session_with_analysis($1,$2::uuid[],$3,$4) as ok',[session.id,ids,ids.length,model])).rows[0].ok;
  const closing=session=>db.query("update sessions set recording_status='closing' where id=$1",[session.id]);
  const runs=async session=>(await db.query('select id,start_mode,model,status from analysis_runs where session_id=$1',[session.id])).rows;

  const manual=await recording();
  await closing(manual);
  assert.equal(await close(manual),true);
  assert.deepEqual(await runs(manual),[]);

  await db.query('update projects set auto_analysis_enabled=true where id=$1',[project.id]);
  assert.equal(await close(manual),true);
  assert.deepEqual(await runs(manual),[]);

  const session=await recording();
  await assert.rejects(close(session),/session not closing/);
  await closing(session);
  assert.equal(await close(session,[]),false);
  assert.deepEqual(await runs(session),[]);
  assert.equal(await close(session),true);
  assert.equal(await close(session),true);
  const [first]=await runs(session);
  assert.equal(first.start_mode,'automatic');
  assert.equal(first.status,'queued');
  assert.equal(first.model,'gpt-5-mini');
  assert.equal((await db.query("select analysis_status,sync_status from sessions where id=$1",[session.id])).rows[0].sync_status,'synced');
  assert.equal((await db.query("select snapshot #>> '{event_contents,content_jsonb,question}' as raw from analysis_inputs where run_id=$1",[first.id])).rows[0].raw,'검증용 질문');
  assert.equal((await runs(session)).length,1);
  await assert.rejects(db.query('select prm_create_analysis_run($1,$2)',[session.id,'gpt-5-mini']),{code:'23505'});
  await db.query("update analysis_runs set status='failed' where id=$1",[first.id]);
  assert.equal(await close(session),true);
  assert.equal((await runs(session)).length,1);
  await db.query('select prm_create_analysis_run($1,$2)',[session.id,'gpt-5-mini']);
  assert.deepEqual((await runs(session)).map(r=>r.start_mode).sort(),['automatic','manual']);

  const empty=await recording(false);
  await closing(empty);
  assert.equal(await close(empty),true);
  assert.deepEqual(await runs(empty),[]);

  const noKey=await recording();
  await closing(noKey);
  assert.equal(await close(noKey,noKey.ids,null),true);
  assert.equal(await close(noKey),true);
  assert.deepEqual(await runs(noKey),[]);
 }finally{await db.close()}
});
