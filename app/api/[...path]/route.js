import { database, requireAppOrigin, checkDatabaseError as check } from '../../../lib/db';
import { NextResponse } from 'next/server';
import { normalizeEvent } from '../../../lib/events';
import {loadDecisionMap,addDecisionChange,removeDecisionChange,addDecisionFlowLink,removeDecisionFlowLink,reviewedContinuation,assertLegacyQuestionOpen} from '../../../lib/project-decisions';
import {summarizeDecisionMap} from '../../../lib/decision-map-summaries';
import {loadProjectSuggestions,requestProjectSuggestions,reviewProjectSuggestion} from '../../../lib/project-decision-suggestions';
import {loadProjectMemory,resolveContinuation} from '../../../lib/project-memory';
import {loadRunRelations,loadRelationSources,createRunRelation,deleteRunRelation,requestRunRelations,requestRunVerification} from '../../../lib/run-relations';
import {loadRunTrail,requestRunTrail,recordTrailReview} from '../../../lib/run-trail';
import {sortAnalysisRuns} from '../../../lib/analysis-view';
import {isSummaryUnavailable,publicSummary} from '../../../lib/summary-worker';
export const dynamic = 'force-dynamic';
const analysisModel=()=>process.env.PRM_ANALYSIS_MODEL?.trim()||'gpt-5-mini';
const analysisConfigured=()=>!!process.env.OPENAI_API_KEY?.trim();
const result = data => NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
async function handler(request, { params }) {
 try {
  requireAppOrigin(request);
  const { path } = await params, db = database(), method = request.method;
  const body = ['POST','DELETE'].includes(method) ? await request.json() : {};
  if(path[0]==='analysis'&&path[2]==='trail'){
   if(path.length===3&&method==='GET')return result(await loadRunTrail(db,path[1],request.nextUrl.searchParams.get('version')));
   if(path.length===4&&path[3]==='job'&&method==='POST'){
    if(!process.env.OPENAI_API_KEY)throw Error('Trail을 만들려면 OPENAI_API_KEY를 설정하세요.');
    return result(await requestRunTrail(db,path[1]));
   }
   if(path.length===4&&path[3]==='review'&&method==='POST')return result(await recordTrailReview(db,path[1],body));
  }
  if(path[0]==='analysis'&&path[2]==='relations'){
   if(path.length===3&&method==='GET')return result(await loadRunRelations(db,path[1]));
   if(path.length===3&&method==='POST')return result(await createRunRelation(db,path[1],body));
   if(path.length===4&&path[3]==='job'&&method==='POST'){
    if(!process.env.OPENAI_API_KEY)throw Error('AI 관계 분석을 사용하려면 OPENAI_API_KEY를 설정하세요.');
    return result(await requestRunRelations(db,path[1]));
   }
   if(path.length===4&&path[3]==='verification'&&method==='POST'){
    if(!process.env.OPENAI_API_KEY)throw Error('근거 검증을 사용하려면 OPENAI_API_KEY를 설정하세요.');
    return result(await requestRunVerification(db,path[1]));
   }
   if(path.length===4&&method==='DELETE')return result(await deleteRunRelation(db,path[1],path[3]));
  }
  if(path[0]==='analysis'&&path.length===3&&path[2]==='relation-sources'&&method==='GET'){
   return result(await loadRelationSources(db,path[1]));
  }
  if(path[0]==='analysis'&&path.length===4&&path[2]==='source'&&method==='GET'){
   const {data,error}=await db.from('analysis_inputs').select('snapshot').eq('run_id',path[1]).eq('event_id',path[3]).single();check(error);return result(data.snapshot);
  }
  if(path[0]==='analysis'&&path.length===3&&path[2]==='summary'&&method==='POST'){
   if(!process.env.OPENAI_API_KEY)throw Error('AI 분석 연결 설정이 필요합니다.');
   const {data,error}=await db.rpc('prm_request_summary',{p_run:path[1]});
   if(isSummaryUnavailable(error))throw Error('요약 DB 설정이 필요합니다. db/summary.sql을 적용하세요.');
   check(error);return result(publicSummary(data[0]));
  }
  if (path[0] === 'projects' && path.length === 1 && method === 'GET') {
   const { data, error } = await db.from('projects').select('*,sessions(*)').order('created_at', { ascending: false }); check(error); return result(data);
  }
  if (path[0] === 'projects' && path.length === 1 && method === 'POST') {
   if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 100) throw new Error('프로젝트 이름을 확인하세요.');
   const { data, error } = await db.from('projects').insert({ title: body.title.trim(), objective: String(body.objective || '').slice(0,1000) }).select().single(); check(error); return result(data);
  }
  if (path[0] === 'projects' && path.length === 2 && method === 'DELETE') {
   const { error } = await db.from('projects').delete().eq('id',path[1]); check(error); return result({ ok: true });
  }
  if(path[0]==='projects'&&path.length===3&&path[2]==='auto-analysis'&&method==='POST'){
   if(typeof body.enabled!=='boolean')throw Error('자동 분석 설정 값을 확인해 주세요.');
   if(body.enabled&&!analysisConfigured())throw Error('자동 분석을 켜려면 OPENAI_API_KEY를 설정해 주세요.');
   const {data,error}=await db.from('projects').update({auto_analysis_enabled:body.enabled})
    .eq('id',path[1]).select('id,auto_analysis_enabled').single();
   if(['PGRST204','42703'].includes(error?.code))throw Error('자동 분석을 사용하려면 db/auto-analysis.sql을 적용해 주세요.');
   check(error);
   return result(data);
  }
  if(path[0]==='projects'&&path[2]==='decision-map'){
   if(path.length===3&&method==='GET')return result(await loadDecisionMap(db,path[1]));
   if(path.length===4&&path[3]==='summaries'&&method==='POST'){
    if(!analysisConfigured())throw Error('AI 요약을 사용하려면 OPENAI_API_KEY를 설정해 주세요.');
    const projectId=path[1];
    const map=await loadDecisionMap(db,projectId);
    if(!map.available)throw Error('의사결정 지도를 먼저 설정해 주세요.');
    const {data,error}=await db.from('projects').select('objective').eq('id',projectId).single();
    check(error);
    return result(await summarizeDecisionMap({projectId,map,objective:data.objective,model:analysisModel()}));
   }
   if(path.length===4&&path[3]==='changes'&&method==='POST')return result(await addDecisionChange(db,path[1],body));
   if(path.length===5&&path[3]==='changes'&&method==='DELETE')return result(await removeDecisionChange(db,path[1],path[4]));
   if(path.length===4&&path[3]==='flow-links'&&method==='POST')return result(await addDecisionFlowLink(db,path[1],body));
   if(path.length===5&&path[3]==='flow-links'&&method==='DELETE')return result(await removeDecisionFlowLink(db,path[1],path[4]));
   if(path.length===4&&path[3]==='suggestions'){
    if(method==='GET')return result(await loadProjectSuggestions(db,path[1]));
    if(method==='POST'){
     if(!analysisConfigured())throw Error('AI 변경 제안을 사용하려면 OPENAI_API_KEY를 설정해 주세요.');
     return result(await requestProjectSuggestions(db,path[1]));
    }
   }
   if(path.length===5&&path[3]==='suggestions'&&method==='POST'){
    return result(await reviewProjectSuggestion(db,path[1],path[4],body.action));
   }
  }
  if (path[0] === 'projects' && path.length === 3 && path[2] === 'memory' && method === 'GET') {
   return result(await loadProjectMemory(db, path[1]));
  }
  if (path[0] === 'projects' && path.length === 3 && path[2] === 'sessions' && method === 'POST') {
   const values = {project_id: path[1], device_id: body.device_id};
   if (body.continuation !== undefined) {
    if(body.continuation?.trailId)values.continuation=await reviewedContinuation(db,path[1],body.continuation);
    else{
     values.continuation=await resolveContinuation(db,path[1],body.continuation);
     await assertLegacyQuestionOpen(db,path[1],values.continuation.source);
    }
   }
   const {data, error} = await db.from('sessions').insert(values).select().single();
   if (values.continuation && ['PGRST204', '42703'].includes(error?.code)) {
    throw Error('질문을 이어가려면 db/continuation.sql을 먼저 적용해 주세요.');
   }
   check(error);
   return result(data);
  }
  if(path[0]==='sessions'&&path.length===3&&path[2]==='analysis'&&method==='GET'){
   const selection = '*,episodes(*,reasoning_objects(*,object_evidence_links(*)))';
   const requested = request.nextUrl.searchParams.get('run');
   const recent = db.from('analysis_runs').select(selection).eq('session_id',path[1]).order('created_at',{ascending:false}).limit(10);
   const [response, pinned] = await Promise.all([recent, requested
    ? db.from('analysis_runs').select(selection).eq('session_id',path[1]).eq('id',requested).eq('status','complete').maybeSingle()
    : null]);
   const {data,error} = response;
   if(error&&['PGRST205','PGRST200','42P01'].includes(error.code))return result({available:false,runs:[],message:'분석 DB 설정이 필요합니다.'});
   check(error);
   if (pinned) check(pinned.error);
   const runs = sortAnalysisRuns(pinned?.data && !data.some(run => run.id === pinned.data.id) ? [...data, pinned.data] : data);let summaryAvailable=true,summaries=[];
   if(runs.length){
    const response=await db.from('analysis_summary_jobs').select('run_id,version,status,result,error,created_at,completed_at,progress:checkpoint->progress').in('run_id',runs.map(run=>run.id));
    if(isSummaryUnavailable(response.error))summaryAvailable=false;else{check(response.error);summaries=response.data;}
   }
   const completedIds=runs.filter(run=>run.status==='complete').map(run=>run.id);
   const coverageByRun=new Map();
   if(completedIds.length){
    const coverage=await db.from('analysis_steps').select('run_id,omitted:result->grounding->omitted_count,limited:result->grounding->limited_count')
     .in('run_id',completedIds).eq('stage','extraction');
    check(coverage.error);
    for(const step of coverage.data){
     const run=coverageByRun.get(step.run_id)||{};
     if(Number.isInteger(step.omitted)&&step.omitted>0)run.omitted_objects=(run.omitted_objects||0)+step.omitted;
     if(Number.isInteger(step.limited)&&step.limited>0)run.limited_objects=(run.limited_objects||0)+step.limited;
     coverageByRun.set(step.run_id,run);
    }
   }
   return result({available:true,summary_available:summaryAvailable,runs:runs.map(run=>({...run,
    ...coverageByRun.get(run.id),
    summary:publicSummary(summaries.find(job=>job.run_id===run.id))})),configured:analysisConfigured()});
  }
  if(path[0]==='sessions'&&path.length===3&&path[2]==='analysis'&&method==='POST'){
   if(!analysisConfigured())throw Error('AI 분석을 사용하려면 OPENAI_API_KEY를 설정하세요.');
   const {data,error}=await db.rpc('prm_create_analysis_run',{p_session:path[1],p_model:analysisModel()});
   check(error);return result({id:data,status:'queued'});
  }
  if(path[0]==='sessions'&&path.length===4&&path[2]==='analysis'&&path[3]==='resume'&&method==='POST'){
   if(!analysisConfigured())throw Error('AI 분석을 사용하려면 OPENAI_API_KEY를 설정하세요.');
   if(typeof body.runId!=='string'||!body.runId)throw Error('이어서 실행할 분석을 확인해 주세요.');
   const {data,error}=await db.rpc('prm_resume_analysis_run',{p_session:path[1],p_run:body.runId});
   if(error?.code==='PGRST202')throw Error('분석을 이어서 실행하려면 db/analysis-orchestration.sql을 적용해 주세요.');
   check(error);return result({id:data});
  }
  if (path[0] === 'sessions' && path.length === 2 && method === 'DELETE') {
   const { error } = await db.from('sessions').delete().eq('id',path[1]).eq('recording_status','closed'); check(error); return result({ ok:true });
  }
  if (path[0] === 'sessions' && path[2] === 'events' && method === 'GET') {
   const { data,error } = await db.from('events').select('*,event_contents(*)').eq('session_id',path[1]).order('client_seq'); check(error); return result(data);
  }
  if (path[0] === 'sessions' && path[2] === 'events' && method === 'POST') {
   const { data: session,error: se } = await db.from('sessions').select('*').eq('id',path[1]).single(); check(se);
   if (session.recording_status === 'closed') throw new Error('종료된 세션입니다.');
   if (!Array.isArray(body.events) || body.events.length > 50) throw new Error('이벤트 배치를 확인하세요.');
   const items = [];
   for (const event of body.events) {
    try {
     if (event.device_id !== session.device_id || !['search','page_view','llm_exchange','copy_highlight'].includes(event.event_type)) throw new Error('장치 또는 이벤트 유형이 올바르지 않습니다.');
     const normalized = normalizeEvent(event);
     if (JSON.stringify(normalized.content ?? null).length > 250000) throw new Error('본문 크기 한도를 초과했습니다.');
     const { data, error } = await db.rpc('prm_store_event', { p_session:path[1], p_event:normalized }); check(error);
     items.push({client_event_id:event.client_event_id,status:data});
    } catch(e) { items.push({client_event_id:event.client_event_id,status:'error',message:e.message}); }
   }
   return result({items});
  }
  if (path[0] === 'sessions' && path[2] === 'closing' && method === 'POST') {
   const {data:existing,error:lookupError} = await db.from('sessions').select('*').eq('id',path[1]).single(); check(lookupError); if(existing.recording_status==='closing'||existing.recording_status==='closed') return result(existing); const {data,error} = await db.from('sessions').update({recording_status:'closing',sync_status:'pending'}).eq('id',path[1]).eq('recording_status','recording').select().single(); check(error); return result(data);
  }
  if (path[0] === 'sessions' && path.length===3 && path[2] === 'close' && method === 'POST') {
   const ids=body.event_ids;
   if (!Array.isArray(ids) || new Set(ids).size !== ids.length || body.last_seq !== ids.length) throw new Error('전송 목록 또는 순번이 올바르지 않습니다.');
   const values={p_session:path[1],p_ids:ids,p_last_seq:body.last_seq};
   const closed=await db.rpc('prm_close_session_with_analysis',{
    ...values,p_model:analysisConfigured()?analysisModel():null
   });
   const {data:ok,error}=closed.error?.code==='PGRST202' ? await db.rpc('prm_close_session',values) : closed;
   check(error);
   return result({ok});
  }
  return NextResponse.json({error:'찾을 수 없습니다.'},{status:404});
 } catch(error) { return NextResponse.json({error:error.message,...(error.code === 'continuation_unavailable' ? {code:error.code} : {})},{status:error.status===503?503:400,headers:{'Cache-Control':'no-store'}}); }
}
export { handler as GET, handler as POST, handler as DELETE };
