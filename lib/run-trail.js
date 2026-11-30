import {checkDatabaseError as check} from './db.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isId=value=>typeof value==='string'&&uuid.test(value);
const missing=error=>['42P01','PGRST200','PGRST202','PGRST205'].includes(error?.code);
const read=({data,error})=>{check(error);return data};

export async function loadRunTrail(db,runId,selected){
 if(!isId(runId)||(selected&&!isId(selected)))throw Error('분석과 Trail 버전을 확인해 주세요.');
 const job=await db.from('analysis_trail_jobs').select('status,error').eq('run_id',runId).maybeSingle();
 if(missing(job.error))return {available:false};
 check(job.error);
 const versions=read(await db.from('session_trails').select('id,version,created_at')
  .eq('run_id',runId).order('created_at',{ascending:false}).order('id'));
 const id=selected||versions[0]?.id;
 if(!id)return {available:true,job:job.data,versions,trail:null,reviews:[]};
 const trail=read(await db.from('session_trails').select('id,version,created_at,content')
  .eq('run_id',runId).eq('id',id).maybeSingle());
 if(!trail)throw Error('선택한 Trail 버전을 찾을 수 없어요.');
 const reviews=[];
 for(let offset=0;;offset+=200){
  const page=read(await db.from('trail_user_reviews').select('id,target_kind,target_id,action,note,created_at')
   .eq('run_id',runId).eq('trail_id',id).order('created_at').order('id').range(offset,offset+199));
  reviews.push(...page);
  if(page.length<200)break;
 }
 return {available:true,job:job.data,versions,trail,reviews};
}

export async function requestRunTrail(db,runId){
 if(!isId(runId))throw Error('분석 식별자를 확인해 주세요.');
 const result=await db.rpc('prm_request_trail',{p_run:runId});
 if(missing(result.error))throw Error('Trail 기능을 사용하려면 db/session-trail.sql을 적용해 주세요.');
 return {status:read(result)};
}

export async function recordTrailReview(db,runId,body){
 const {trailId,requestId,kind,targetId,action,note=''}=body??{};
 if(![runId,trailId,requestId,targetId].every(isId)||!['object','relation','gap'].includes(kind)){
  throw Error('검토할 Trail 항목을 확인해 주세요.');
 }
 if(!['accepted','corrected','rejected','deferred'].includes(action)
   ||typeof note!=='string'||note.trim().length>1000||(action==='corrected'&&!note.trim())){
  throw Error('보완 내용을 입력하거나 검토 상태를 다시 선택해 주세요.');
 }
 const data=read(await db.rpc('prm_review_trail_item',{
  p_run:runId,p_trail:trailId,p_request:requestId,p_kind:kind,p_target:targetId,p_action:action,p_note:note.trim()
 }));
 const row=Array.isArray(data)?data[0]:data;
 return {id:row.id,target_kind:row.target_kind,target_id:row.target_id,action:row.action,note:row.note,created_at:row.created_at};
}
