import {checkDatabaseError as check} from './db.js';
import {structuredCall} from './analysis.js';
import {prepareTrail,synthesizeTrail,TRAIL_VERSION} from './session-trail.js';

export const trailUnavailable=error=>['42P01','PGRST200','PGRST202','PGRST205'].includes(error?.code);
const read=({data,error})=>{check(error);return data};

export async function processTrailJob(db,job,worker,{call=structuredCall}={}){
 const usage={...(job.usage||{})};
 async function write(values){
  const rows=read(await db.from('analysis_trail_jobs').update(values).eq('run_id',job.run_id)
   .eq('status','processing').eq('worker_id',worker).select('run_id'));
  if(!rows.length)throw Error('Trail 작업의 실행 권한이 변경됐어요.');
 }
 async function heartbeat(){await write({heartbeat_at:new Date().toISOString()})}
 try{
  const verified=read(await db.from('analysis_verification_jobs').select('status,completed_at').eq('run_id',job.run_id).single());
  if(verified.status!=='complete')throw Error('근거 검증이 끝난 뒤 Trail을 만들 수 있어요.');
  const [run,relations,reviews,gaps]=await Promise.all([
   db.from('analysis_runs').select('model,episodes(id,sequence,title,goal,reasoning_objects(id,type,speaker,text,object_evidence_links(event_id,field,quote)))')
    .eq('id',job.run_id).single().then(read),
   db.from('reasoning_relations').select('id,from_reasoning_id,to_reasoning_id,relation_type,explanation,relation_evidence_links(event_id,field,quote)')
    .eq('run_id',job.run_id).order('id').limit(81).then(read),
   db.from('relation_verifications').select('relation_id,verdict,note,checked_sources').eq('run_id',job.run_id).then(read),
   db.from('reasoning_gaps').select('id,object_id,relation_id,gap_type,description,question_to_user,checked_sources').eq('run_id',job.run_id).then(read)
  ]);
  if(relations.length>80)throw Error('Trail 관계 수가 검증 한도(80개)를 초과했어요.');
  const context=prepareTrail({run,relations,reviews,gaps});
  const result=await synthesizeTrail(context,{checkpoint:job.checkpoint,
   call:async options=>{await heartbeat();return call(options)},
   onUsage:async value=>{
    for(const key of ['input_tokens','output_tokens','total_tokens'])if(Number.isFinite(value[key]))usage[key]=(usage[key]||0)+value[key];
    await write({usage,heartbeat_at:new Date().toISOString()});
   }
  });
  if(!job.checkpoint)await write({checkpoint:result.checkpoint,heartbeat_at:new Date().toISOString()});
  const trailId=read(await db.rpc('prm_finish_trail',{
   p_run:job.run_id,p_worker:worker,p_verified_at:verified.completed_at,p_version:TRAIL_VERSION,p_content:result.content
  }));
  return {status:'complete',trailId};
 }catch(error){
  const message=error.message.slice(0,1000);
  try{await write({status:'failed',completed_at:new Date().toISOString(),error:message})}
  catch{return {status:'stopped',error:message}}
  return {status:'failed',error:message};
 }
}
