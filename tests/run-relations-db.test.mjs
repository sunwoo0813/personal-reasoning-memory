import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {exactRelationQuote} from '../lib/relation-types.js';

test('manual relation saves its own run-scoped evidence atomically', async () => {
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls');
  for(const file of ['schema','analysis','summary','demo-project','relations','relations']){
   await db.exec(readFileSync('db/'+file+'.sql','utf8').replace('create extension if not exists pgcrypto;',''));
  }
  const {rows:[newest,older]}=await db.query(`select r.id,array_agg(o.id order by o.type) as objects,
   (select i.event_id from analysis_inputs i where i.run_id=r.id limit 1) as event
   from analysis_runs r join sessions s on s.id=r.session_id join reasoning_objects o on o.run_id=r.id
   group by r.id,s.started_at order by s.started_at desc`);
  const [from,to]=newest.objects;
  const explanation='확인한 한계와 이후 선택이 연결됩니다.';
  const quote='실시간 제보는 참여가 적으면 정보가 비어.';
  const add=(run=newest.id,a=from,b=to,type='SUPPORTS',event=newest.event,selected=quote)=>db.query(
   'select prm_add_manual_relation($1,$2,$3,$4,$5,$6,$7,$8) as relation',
   [run,a,b,type,explanation,event,'question',selected]
  );
  await assert.rejects(add(newest.id,from,older.objects[0]),/같은 분석/);
  await assert.rejects(add(newest.id,from,from),/서로 다른/);
  await assert.rejects(add(newest.id,from,to,'SUPPORTS',older.event),/해당 인용을 찾을 수 없어요/);
  await assert.rejects(add(newest.id,from,to,'SUPPORTS',newest.event,'원문에 없는 인용'),/해당 인용을 찾을 수 없어요/);
  assert.equal((await db.query('select * from reasoning_relations')).rows.length,0);
  await db.exec('set role service_role');
  const {rows:[{relation}]}=await add();
  assert.equal(relation.origin,'manual');
  assert.equal(relation.support_status,'unverified');
  assert.equal(relation.relation_evidence_links[0].quote,quote);
  assert.equal(relation.relation_evidence_links[0].event_id,newest.event);
  assert.equal(relation.relation_evidence_links[0].start_offset,0);
  await assert.rejects(add(),{code:'23505'});
  const {rows:[{relation:symmetric}]}=await add(newest.id,to,from,'CONTRADICTS');
  assert.deepEqual([symmetric.from_reasoning_id,symmetric.to_reasoning_id],[from,to].sort());
  await assert.rejects(add(newest.id,from,to,'CONTRADICTS'),{code:'23505'});
  await db.query('delete from reasoning_relations where run_id=$1 and id=$2',[newest.id,relation.id]);
  assert.equal((await db.query('select id from relation_evidence_links where relation_id=$1',[relation.id])).rows.length,0);
  await db.exec('reset role');
  for(const role of ['anon','authenticated']){
   const {rows:[permissions]}=await db.query(`select has_table_privilege($1,'reasoning_relations','select') as read,
    has_function_privilege($1,'prm_add_manual_relation(uuid,uuid,uuid,text,text,uuid,text,text)','execute') as write`,[role]);
   assert.deepEqual(permissions,{read:false,write:false});
  }
 }finally{await db.close()}
});

test('quote selection preserves original line endings and literal punctuation',()=>{
 assert.equal(exactRelationQuote('초안 (A)\r\n결정 [B] + 변경','(A)\n결정 [B] +'),'(A)\r\n결정 [B] +');
 assert.equal(exactRelationQuote('원래 문장','원래 문장'),'원래 문장');
 assert.equal(exactRelationQuote('원래 문장','새 문장'),'');
});
