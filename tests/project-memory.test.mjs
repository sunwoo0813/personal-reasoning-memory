import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {createClient} from '@supabase/supabase-js';
import {loadProjectMemory, resolveContinuation} from '../lib/project-memory.js';

const demo = 'dbb60201-0000-4000-8000-000000000001';

test('demo memory reads completed runs and preserves a continued question after source deletion', async () => {
 const sql = new PGlite();
 try {
  await sql.exec('create role anon; create role authenticated; create role service_role bypassrls');
  for (const file of ['schema','analysis','summary','continuation','continuation','demo-project','demo-project']) {
   await sql.exec(readFileSync('db/'+file+'.sql','utf8').replace('create extension if not exists pgcrypto;', ''));
  }
  const sessions = (await sql.query('select id, started_at from sessions order by started_at desc')).rows;
  assert.equal(sessions.length, 2);
  assert.equal((await sql.query('select count(*)::int as n from sessions where continuation is null')).rows[0].n, 2);
  const sourceRun = (await sql.query('select id from analysis_runs where session_id=$1', [sessions[0].id])).rows[0].id;
  await sql.query(`insert into analysis_runs(session_id, status, model, input_version, input_hash, created_at)
   values ($1, 'failed', 'test', 1, 'test', now()+interval '1 minute')`, [sessions[0].id]);
  const db = createClient('http://localhost:54321', 'test-key', {auth: {persistSession: false}, global: {
   fetch: async input => {
    const url = new URL(input);
    const filters = Object.fromEntries([...url.searchParams].filter(([, value]) => value.startsWith('eq.')).map(([key, value]) => [key, value.slice(3)]));
    const table = url.pathname.split('/').at(-1);
    let rows;
    if (table === 'sessions') {
     rows = (await sql.query(`select id,started_at from sessions where project_id=$1 and recording_status=$2 and sync_status=$3
      and ($4::uuid is null or id=$4) order by started_at desc,id limit 5`, [filters.project_id, filters.recording_status, filters.sync_status, filters.id ?? null])).rows;
    } else if (table === 'analysis_runs') {
     rows = (await sql.query(`select r.id, (select jsonb_agg(to_jsonb(e)||jsonb_build_object('reasoning_objects',
      (select jsonb_agg(to_jsonb(o)||jsonb_build_object('object_evidence_links',
       (select jsonb_agg(to_jsonb(l)) from object_evidence_links l where l.object_id=o.id)))
      from reasoning_objects o where o.episode_id=e.id))) from episodes e where e.run_id=r.id) as episodes
      from analysis_runs r where session_id=$1 and status=$2 and ($3::uuid is null or r.id=$3)
      order by created_at desc,r.id limit 1`, [filters.session_id, filters.status, filters.id ?? null])).rows;
    } else if (table === 'analysis_summary_jobs') {
     const ids = filters.run_id ? [filters.run_id] : url.searchParams.get('run_id').slice(4,-1).split(',');
     rows = (await sql.query('select run_id,status,result from analysis_summary_jobs where run_id=any($1::uuid[])', [ids])).rows;
    } else throw Error('Unexpected table '+table);
    return Response.json(rows);
   }
  }});
  const memory = await loadProjectMemory(db, demo);
  assert.equal(memory.decisions[0].source.runId, sourceRun);
  assert.deepEqual(memory.history.map(item => item.judgment.type), ['hypothesis','decision']);
  assert.match(memory.history.at(-1).judgment.quote, /참여가 적으면 정보가 비어/);
  assert.equal(memory.related[0].item.source.sessionId, sessions[1].id);
  assert.ok(memory.related[0].matches.includes('혼잡도'));
  const handoff = await resolveContinuation(db, demo, memory.latest.question.source);
  assert.equal(handoff.text, '예상치가 실제 혼잡도와 얼마나 일치하는가?');
  await assert.rejects(resolveContinuation(db, 'dbb60201-0000-4000-8000-000000000099', memory.latest.question.source), {code:'continuation_unavailable'});
  await assert.rejects(resolveContinuation(db, demo, memory.decisions[0].source), {code:'continuation_unavailable'});
  const continued = (await sql.query('insert into sessions(project_id,device_id,continuation) values ($1,gen_random_uuid(),$2) returning id', [demo,handoff])).rows[0];
  await sql.query('delete from analysis_summary_jobs where run_id=$1', [sourceRun]);
  const withoutRecap = await loadProjectMemory(db, demo);
  assert.equal(withoutRecap.decisions[0].source.runId, sourceRun);
  assert.equal(withoutRecap.latest.question, null);
  await sql.query('delete from sessions where id=$1', [handoff.source.sessionId]);
  assert.deepEqual((await sql.query('select continuation from sessions where id=$1', [continued.id])).rows[0].continuation, handoff);
 } finally {
  await sql.close();
 }
});
