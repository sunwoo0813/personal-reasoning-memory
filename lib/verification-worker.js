import {structuredCall} from './analysis.js';
import {prepareVerification,verifyRelations} from './relation-verification.js';
import {checkDatabaseError as check} from './db.js';

export const verificationUnavailable=error=>['42P01','PGRST200','PGRST202','PGRST205'].includes(error?.code);
const read=({data,error})=>{check(error);return data};

export async function processVerificationJob(db,job,worker,{call=structuredCall}={}){
 const usage={...(job.usage||{})};
 async function write(values){
  const rows=read(await db.from('analysis_verification_jobs').update(values).eq('run_id',job.run_id)
   .eq('status','processing').eq('worker_id',worker).select('run_id'));
  if(!rows.length)throw Error('근거 검증 작업의 실행 권한이 변경됐어요.');
 }
 async function heartbeat(){await write({heartbeat_at:new Date().toISOString()})}
 try{
  const [run,relations]=await Promise.all([
   db.from('analysis_runs').select('model,status,episodes(sequence,title,reasoning_objects(id,type,speaker,text,object_evidence_links(id,event_id,field,quote)))')
    .eq('id',job.run_id).single().then(read),
   db.from('reasoning_relations').select('id,from_reasoning_id,to_reasoning_id,relation_type,explanation,relation_evidence_links(id,event_id,field,quote)')
    .eq('run_id',job.run_id).limit(81).then(read)
  ]);
  if(run.status!=='complete')throw Error('사고 요소 추출이 완료된 분석이 필요해요.');
  const events=[];
  for(let offset=0;;offset+=200){
   const page=read(await db.from('analysis_inputs').select('snapshot').eq('run_id',job.run_id).order('position').range(offset,offset+199));
   events.push(...page.map(item=>item.snapshot));
   if(page.length<200)break;
  }
  const context=prepareVerification(run.episodes,relations,events,run.model);
  const result=await verifyRelations(context,{checkpoint:job.checkpoint,
   call:async options=>{await heartbeat();return call(options)},
   onUsage:async value=>{
    for(const key of ['input_tokens','output_tokens','total_tokens'])if(Number.isFinite(value[key]))usage[key]=(usage[key]||0)+value[key];
    await write({usage,heartbeat_at:new Date().toISOString()});
   }
  });
  if(!job.checkpoint)await write({checkpoint:result.checkpoint,heartbeat_at:new Date().toISOString()});
  const count=read(await db.rpc('prm_finish_verification',{
   p_run:job.run_id,p_worker:worker,p_reviews:result.reviews,p_gaps:result.gaps
  }));
  return {status:'complete',count};
 }catch(error){
  const message=error.message.slice(0,1000);
  try{await write({status:'failed',completed_at:new Date().toISOString(),error:message})}
  catch{return {status:'stopped',error:message}}
  return {status:'failed',error:message};
 }
}
