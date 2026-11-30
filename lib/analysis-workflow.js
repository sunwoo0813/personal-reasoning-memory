import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {analyzeEvents,structuredCall} from './analysis.js';
import {checkDatabaseError} from './db.js';
import {processRelationJob,relationJobsUnavailable} from './relation-worker.js';
import {processVerificationJob,verificationUnavailable} from './verification-worker.js';
import {processTrailJob,trailUnavailable} from './trail-worker.js';
import {processSummaryJob,isSummaryUnavailable} from './summary-worker.js';
import {processProjectSuggestions,suggestionsUnavailable} from './project-decision-suggestions.js';

const read=({data,error})=>{checkDatabaseError(error);return data};
const StageState=Annotation.Root({
 analysis:Annotation(),relations:Annotation(),verification:Annotation(),trail:Annotation(),summary:Annotation(),suggestions:Annotation()
});
const stages={
 relations:{claim:'prm_claim_relations',process:processRelationJob,unavailable:relationJobsUnavailable,sql:'relation-agent'},
 verification:{claim:'prm_claim_verification',process:processVerificationJob,unavailable:verificationUnavailable,sql:'relation-verification'},
 trail:{claim:'prm_claim_trail',process:processTrailJob,unavailable:trailUnavailable,sql:'session-trail'},
 summary:{claim:'prm_claim_summary',process:processSummaryJob,unavailable:isSummaryUnavailable,sql:'summary'}
};

export function createAnalysisWorkflow(db,worker,{reasoningVersion,maxConcurrency,call=structuredCall,logger=console}={}){
 let scopedClaim=true,fencedSave=true,atomicFailure=true;
 const warned=new Set();
 async function followup(stage,preferredRun){
  const definition=stages[stage];
  let claimed;
  if(scopedClaim){
   claimed=await db.rpc('prm_claim_analysis_followup',{p_stage:stage,p_worker:worker,p_preferred_run:preferredRun??null});
   if(claimed.error?.code==='PGRST202')scopedClaim=false;
  }
  if(!scopedClaim)claimed=await db.rpc(definition.claim,{p_worker:worker});
  if(definition.unavailable(claimed.error)){
   if(!warned.has(stage)){
    logger.warn(`${stage} 기능을 사용하려면 db/${definition.sql}.sql을 적용하세요.`);
    warned.add(stage);
   }
   return null;
  }
  const [job]=read(claimed);
  if(!job)return null;
  const result=await definition.process(db,job,worker,{call});
  logger.log(`${stage} ${job.run_id}: ${result.status}${result.error?' — '+result.error:''}`);
  return {id:job.run_id,status:result.status};
 }

 async function extract(run){
  async function heartbeat(){
   const rows=read(await db.from('analysis_runs').update({heartbeat_at:new Date().toISOString()})
    .eq('id',run.id).eq('worker_id',worker).eq('status','processing').select('id'));
   if(!rows.length)throw Error('분석 작업의 실행 권한이 변경됐습니다.');
  }
  async function save({stage,sequence=0,result,usage={}}){
   if(fencedSave){
    const response=await db.rpc('prm_save_analysis_step',{p_run:run.id,p_worker:worker,p_stage:stage,
     p_sequence:sequence,p_result:result,p_usage:usage});
    if(response.error?.code!=='PGRST202'){read(response);return}
    fencedSave=false;
   }
   await heartbeat();
   read(await db.from('analysis_steps').upsert({run_id:run.id,stage,sequence,result,usage}));
  }
  try{
   const inputs=[];
   for(let offset=0;;offset+=500){
    const page=read(await db.from('analysis_inputs').select('snapshot').eq('run_id',run.id).order('position').range(offset,offset+499));
    inputs.push(...page.map(input=>input.snapshot));
    if(page.length<500)break;
   }
   const steps=[];
   for(let offset=0;;offset+=500){
    const page=read(await db.from('analysis_steps').select('*').eq('run_id',run.id).order('stage').order('sequence').range(offset,offset+499));
    steps.push(...page);
    if(page.length<500)break;
   }
   const checkpoint=steps.find(step=>step.stage==='segmentation');
   const policy=checkpoint?.result.extraction_reasoning_policy??reasoningVersion;
   const result=await analyzeEvents(inputs,{
    model:run.model,reasoningVersion:policy,maxConcurrency,checkpoint,
    extractionCheckpoints:steps.filter(step=>step.stage==='extraction'),restartIncompleteGrounding:true,
    call:async options=>{await heartbeat();return call(options)},
    onGroundingAudit:({sequence,audit})=>save({stage:'extraction',sequence,result:{grounding_audit:audit},usage:audit.usage}),
    onCheckpoint:step=>save(step.stage==='segmentation'?{...step,result:{...step.result,extraction_reasoning_policy:policy}}:step)
   });
   read(await db.rpc('prm_finish_analysis_run',{p_run:run.id,p_worker:worker,p_result:result}));
   logger.log(`Analysis ${run.id}: extracted ${result.episodes.length} episodes.`);
   return 'complete';
  }catch(error){
   const message=error.message.slice(0,1000);
   let saved;
   if(atomicFailure){
    const response=await db.rpc('prm_fail_analysis_run',{p_run:run.id,p_worker:worker,p_error:message});
    if(response.error?.code==='PGRST202')atomicFailure=false;
    else saved=read(response);
   }
   if(!atomicFailure){
    const rows=read(await db.from('analysis_runs').update({status:'failed',error:message,completed_at:new Date().toISOString()})
     .eq('id',run.id).eq('worker_id',worker).eq('status','processing').select('id'));
    saved=rows.length>0;
    if(saved)read(await db.from('sessions').update({analysis_status:'failed'}).eq('id',run.session_id));
   }
   logger.error(`Analysis ${run.id}: ${message}`);
   return saved?'failed':'stopped';
  }
 }

 return new StateGraph(StageState)
  .addNode('extract',async()=>{
   const [run]=read(await db.rpc('prm_claim_analysis_run',{p_worker:worker}));
   return {analysis:run?{id:run.id,status:await extract(run)}:null};
  })
  .addNode('infer_relations',async({analysis})=>({relations:await followup('relations',analysis?.id)}))
  .addNode('verify',async({relations,analysis})=>({verification:await followup('verification',relations?.id??analysis?.id)}))
  .addNode('synthesize_trail',async({verification,relations,analysis})=>({trail:await followup('trail',verification?.id??relations?.id??analysis?.id)}))
  .addNode('suggest_project_changes',async()=>{
   const response=await db.rpc('prm_claim_project_suggestions',{p_worker:worker});
   if(suggestionsUnavailable(response.error))return {suggestions:null};
   const [job]=read(response);
   if(!job)return {suggestions:null};
   const outcome=await processProjectSuggestions(db,job,worker,{call});
   logger.log(`Project suggestions ${job.project_id}: ${outcome.status}${outcome.error?' — '+outcome.error:''}`);
   return {suggestions:{id:job.project_id,status:outcome.status}};
  })
  .addNode('summarize',async({analysis})=>({summary:await followup('summary',analysis?.id)}))
  .addNode('finish_tick',()=>({}))
  .addEdge(START,'extract')
  .addEdge('extract','infer_relations')
  .addEdge('infer_relations','verify')
  .addEdge('verify','synthesize_trail')
  .addEdge('extract','summarize')
  .addEdge('synthesize_trail','suggest_project_changes')
  .addEdge(['suggest_project_changes','summarize'],'finish_tick')
  .addEdge('finish_tick',END)
  .compile();
}
