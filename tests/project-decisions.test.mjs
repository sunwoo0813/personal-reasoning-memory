import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {buildDecisionMap} from '../lib/project-decisions.js';
import {canLinkDecisionFlow,layoutDecisionFlow} from '../lib/decision-flow.js';
import {generateProjectSuggestions} from '../lib/project-decision-suggestions.js';

const quote={event_id:'event',field:'question',quote:'원래 발언'};
const entry=(id,type)=>({id,kind:'object',type,speaker:'user',episode:'episode',text:id,sources:[quote]});
const review=(target_id,action='accepted',note='')=>({target_kind:'object',target_id,action,note});
const session=(id,started_at,topic,items,reviews=[])=>({session_id:id,started_at,trail_id:reviews.length?'trail-'+id:null,run_id:'run-'+id,
 content:{episodes:[{id:'episode',title:topic,sequence:1}],items},reviews,positions:{}});
const change=(id,from,to,type)=>({id,from_trail_id:from[0],from_object_id:from[1],to_trail_id:to[0],to_object_id:to[1],type,note:'사후 이유'});

test('project diagram covers the first session and replaces or resolves only explicitly linked reviewed objects',()=>{
 const rows=[
  session('0','2026-09-01','탐색',[entry('early','hypothesis')]),
  session('1','2026-10-01','지도',[entry('old','decision'),entry('question','open_question')],[review('old'),review('question')]),
  session('2','2026-10-03','UI',[entry('independent','decision')],[review('independent')]),
  session('3','2026-10-04','예상치',[entry('new','decision')],[review('new','corrected','시간대별로 표시')]),
  session('4','2026-10-07','지도',[entry('rejected','decision'),entry('unknown','decision')],[review('rejected','rejected')]),
  session('5','2026-10-09','녹화',[])
 ];
 const empty=buildDecisionMap(rows,[]);
 assert.deepEqual(empty.current.map(node=>node.text),['old','independent','new']);
 assert.equal(empty.edges.length,0);
 const result=buildDecisionMap(rows,[
  change('revision',['trail-3','new'],['trail-1','old'],'REVISES'),
  change('answer',['trail-3','new'],['trail-1','question'],'RESOLVES'),
  change('ignored',['trail-4','rejected'],['trail-2','independent'],'REVISES')
 ]);
 assert.equal(result.firstSession.id,'0');
 assert.equal(result.lastSession.id,'5');
 assert.deepEqual(result.current.map(node=>node.text),['independent','new']);
 assert.equal(result.current[1].note,'시간대별로 표시');
 assert.equal(result.openQuestions.length,0);
 assert.deepEqual(result.unchartedSessions.map(item=>item.id),['5']);
 assert.deepEqual(result.inactiveChanges.map(edge=>edge.id),['ignored']);
 assert.ok(result.groups.some(group=>group.nodes.some(node=>node.text==='old'&&node.state==='superseded')
   &&group.nodes.some(node=>node.text==='new'&&node.state==='current')));
});

test('branches occupy separate lanes and a return does not change ordering or decision status',()=>{
 const rows=[
  session('1','2026-10-01','시작',[entry('start','hypothesis')],[review('start')]),
  session('2','2026-10-02','분기 A',[entry('a','hypothesis')]),
  session('3','2026-10-03','분기 B',[entry('b','hypothesis')]),
  session('4','2026-10-04','분기 A',[entry('a-next','decision')],[review('a-next')]),
  session('5','2026-10-05','시작',[entry('main','decision')],[review('main')])
 ];
 const link=(id,from_object_id,to_object_id,type)=>({id,from_object_id,to_object_id,type,note:'경로 설명'});
 const result=buildDecisionMap(rows,[],[
  link('a-lane','start','a','BRANCH'),link('b-lane','start','b','BRANCH'),
  link('a-next','a','a-next','BRANCH'),link('return','a-next','start','RETURNS'),
  link('stale','b','missing','RETURNS'),link('wrong','a','main','RETURNS')
 ]);
 assert.equal(result.groups.length,1);
 const {nodes}=result.groups[0];
 const {laneById,laneCount,main}=layoutDecisionFlow(nodes,result.edges);
 assert.deepEqual(nodes.map(node=>node.source.objectId),['start','a','b','a-next','main']);
 assert.deepEqual([...laneById.values()],[0,1,2,1,0]);
 assert.equal(laneCount,3);
 assert.deepEqual(main,[nodes[0].id,nodes[4].id]);
 assert.deepEqual(result.current.map(node=>node.source.objectId),['a-next','main']);
 assert.deepEqual(result.inactiveChanges.map(edge=>edge.id),['stale','wrong']);
 assert.equal(canLinkDecisionFlow('BRANCH',nodes[2],nodes[1]),false);
 assert.equal(canLinkDecisionFlow('RETURNS',nodes[2],nodes[1]),true);
});

test('project suggestions use supplied cross-session quotes and derive change types from the earlier record',async()=>{
 const map=buildDecisionMap([
  session('1','2026-10-01','혼잡도',[entry('estimate','hypothesis'),entry('cost','open_question')]),
  session('2','2026-10-02','혼잡도',[entry('new','decision'),entry('same','open_question')])
 ],[]);
 const suggestions=await generateProjectSuggestions(map,{call:async({inputData})=>{
  assert.deepEqual(inputData.new_decisions.map(item=>item.text),['new']);
  assert.deepEqual(new Set(inputData.prior_records.map(item=>item.text)),new Set(['estimate','cost']));
  assert.ok(inputData.prior_records.every(item=>item.quote===quote.quote));
  return {result:{suggestions:inputData.prior_records.map(item=>({newer:'N1',older:item.id,reason:'같은 안건의 결론'}))}};
 }});
 assert.deepEqual(Object.fromEntries(suggestions.map(item=>[item.to,item.type])),{cost:'RESOLVES',estimate:'REVISES'});
 await assert.rejects(generateProjectSuggestions(map,{call:async()=>({result:{suggestions:[{newer:'N1',older:'P9',reason:'정의되지 않은 대상'}]}})}),/유효하지 않은 대상/);
});

test('project SQL keeps reviewed Trail while a newer draft is unreviewed and refuses foreign or reversed changes',async()=>{
 const db=new PGlite();
 const project='dbb60201-0000-4000-8000-000000000001',other='dbb60201-0000-4000-8000-000000000079';
 try{
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls');
  for(const file of ['schema','analysis','summary','relations','relation-agent','relation-verification','session-trail','project-decisions','project-decisions','decision-map-flow','decision-map-flow','project-decision-suggestions','project-decision-suggestions','demo-project']){
   await db.exec(readFileSync('db/'+file+'.sql','utf8').replace('create extension if not exists pgcrypto;',''));
  }
  const get=async()=> (await db.query('select * from prm_project_decision_inputs($1) order by started_at',[project])).rows;
  const first=await get();
  assert.equal(first.length,2);
  assert.ok(first.every(row=>row.trail_id===null));
  async function trail(row){
   return (await db.query("insert into session_trails(run_id,version,content) values($1,'session-trail-v1',$2) returning id",
    [row.run_id,{...row.content,overview:[]}])).rows[0].id;
  }
  async function accept(row,id,object){
   await db.query("select * from prm_review_trail_item($1,$2,gen_random_uuid(),'object',$3,'accepted','')",[row.run_id,id,object.id]);
  }
  const [old,recent]=first;
  const hypothesis=old.content.items.find(item=>item.type==='hypothesis'),decision=recent.content.items.find(item=>item.type==='decision');
  const oldId=await trail(old),newId=await trail(recent);
  const worker='dbb60201-0000-4000-8000-000000000098';
  const claim=async()=>(await db.query('select * from prm_claim_project_suggestions($1)',[worker])).rows[0];
  const pending=await claim();
  assert.equal(pending.project_id,project);
  await accept(old,oldId,hypothesis);
  await accept(recent,newId,decision);
  assert.notEqual(await trail(recent),newId);
  const rows=await get();
  assert.deepEqual(rows.map(row=>row.trail_id),[oldId,newId]);
  assert.equal(buildDecisionMap(rows,[]).current[0].source.runId,recent.run_id);
  const link=(project,newTrail,newObject,oldTrail,oldObject)=>db.query(
    "select prm_add_project_decision_change($1,$2,$3,$4,$5,'REVISES','검토 후 방향 변경')",[project,newTrail,newObject,oldTrail,oldObject]);
  await assert.rejects(link(other,newId,decision.id,oldId,hypothesis.id),/같은 프로젝트/);
  await assert.rejects(link(project,oldId,hypothesis.id,newId,decision.id),/이전 기록과 이후 결정/);
  const finish=async job=>(await db.query('select prm_finish_project_suggestions($1,$2,$3,$4::jsonb,null) as status',
   [job.project_id,worker,job.revision,JSON.stringify([{from:decision.id,to:hypothesis.id,type:'REVISES',reason:'검토 후 방향 변경'}])])).rows[0].status;
  assert.equal(await finish(pending),'queued');
  const refresh=await claim();
  assert.ok(refresh.revision>pending.revision);
  assert.equal(await finish(refresh),'complete');
  assert.equal((await db.query('select count(*) from project_decision_changes')).rows[0].count,0);
  const [suggested]=(await db.query("select * from project_decision_suggestions where status='pending'")).rows;
  const approve=async pid=>(await db.query("select prm_review_project_suggestion($1,$2,'approved',$3,$4) as id",
   [pid,suggested.id,newId,oldId])).rows[0].id;
  await assert.rejects(approve(other),/해당 제안을 찾을 수 없어요/);
  const approved=await approve(project);
  assert.equal(await approve(project),approved);
  const changes=(await db.query('select * from project_decision_changes')).rows;
  assert.ok(buildDecisionMap(rows,changes).groups.flatMap(group=>group.nodes).some(node=>node.state==='superseded'));
  await assert.rejects(link(project,newId,decision.id,oldId,hypothesis.id),{code:'23505'});
  const branch=(from,to)=>db.query("insert into project_decision_flow_links(project_id,from_object_id,to_object_id,type,note) values($1,$2,$3,'BRANCH','분기 검토')",
   [project,from,to]);
  await branch(hypothesis.id,decision.id);
  const secondCandidate=recent.content.items.find(item=>item.kind==='object'&&item.id!==decision.id);
  await assert.rejects(branch(secondCandidate.id,decision.id),{code:'23505'});
  const flowLinks=(await db.query('select * from project_decision_flow_links')).rows;
  assert.ok(buildDecisionMap(rows,changes,flowLinks).edges.some(edge=>edge.type==='BRANCH'));
 }finally{await db.close()}
});
