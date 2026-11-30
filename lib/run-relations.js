import {checkDatabaseError as check} from './db.js';
import {relationLabels,relationFieldLabels} from './relation-types.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validId = value => typeof value === 'string' && uuid.test(value);
const missing = error => ['42P01','PGRST200','PGRST202','PGRST205'].includes(error?.code);
const setup = () => Object.assign(Error('관계 기능을 사용하려면 db/relations.sql을 적용해 주세요.'), {code:'relations_unavailable'});

export async function loadRunRelations(db, runId) {
 if (!validId(runId)) throw Error('분석 식별자를 확인해 주세요.');
 const [job,verification] = await Promise.all([
  db.from('analysis_relation_jobs').select('status,error').eq('run_id',runId).maybeSingle(),
  db.from('analysis_verification_jobs').select('status,error').eq('run_id',runId).maybeSingle()
 ]);
 if (!missing(job.error)) check(job.error);
 if (!missing(verification.error)) check(verification.error);
 const {data,error} = await db.from('reasoning_relations')
  .select('*,relation_evidence_links(id,event_id,field,quote,start_offset,end_offset,content_hash)')
  .eq('run_id',runId).order('created_at').order('id');
 if (missing(error)) return {available:false,relations:[]};
 check(error);
 const verificationAvailable=!missing(verification.error);
 let reviews=[],gaps=[];
 if(verificationAvailable&&verification.data){
  const [reviewRows,gapRows]=await Promise.all([
   db.from('relation_verifications').select('relation_id,verdict,note,checked_sources').eq('run_id',runId),
   db.from('reasoning_gaps').select('id,object_id,relation_id,gap_type,description,question_to_user,checked_sources')
    .eq('run_id',runId).order('gap_type').order('id')
  ]);
  check(reviewRows.error);
  check(gapRows.error);
  reviews=reviewRows.data;
  gaps=gapRows.data;
 }
 return {available:true,relations:data,agentAvailable:!missing(job.error),job:job.data??null,
  verificationAvailable,verificationJob:verification.data??null,reviews,gaps};
}

export async function loadRelationSources(db, runId) {
 if (!validId(runId)) throw Error('분석 식별자를 확인해 주세요.');
 const sources = [];
 for (let offset = 0;; offset += 200) {
  const {data,error} = await db.from('analysis_inputs')
   .select('event_id,position,kind:snapshot->>event_type,title:snapshot->metadata->>title,source:snapshot->>source')
   .eq('run_id',runId).order('position').range(offset,offset+199);
  check(error);
  sources.push(...data);
  if (data.length<200) return sources;
 }
}

export async function createRunRelation(db, runId, body) {
 const {fromId,toId,type,explanation,evidence} = body ?? {};
 if (![runId,fromId,toId,evidence?.eventId].every(validId) || fromId.toLowerCase()===toId.toLowerCase()) {
  throw Error('같은 분석의 서로 다른 사고 요소와 원문을 선택해 주세요.');
 }
 if (!Object.hasOwn(relationLabels,type) || !Object.hasOwn(relationFieldLabels,evidence?.field)) {
  throw Error('관계 유형과 근거 필드를 확인해 주세요.');
 }
 if (typeof explanation!=='string' || !explanation.trim() || explanation.trim().length>500) {
  throw Error('관계를 설명하는 문장을 1~500자로 입력해 주세요.');
 }
 if (typeof evidence.quote!=='string' || !evidence.quote.trim() || evidence.quote.length>2000) {
  throw Error('원문에서 2,000자 이내의 인용을 선택해 주세요.');
 }
 const {data,error} = await db.rpc('prm_add_manual_relation',{
  p_run:runId,p_from:fromId,p_to:toId,p_type:type,p_explanation:explanation.trim(),
  p_event:evidence.eventId,p_field:evidence.field,p_quote:evidence.quote
 });
 if (missing(error)) throw setup();
 if (error?.code==='23505') throw Error('이미 추가된 관계입니다.');
 check(error);
 return data;
}

export async function deleteRunRelation(db, runId, relationId) {
 if (![runId,relationId].every(validId)) throw Error('분석과 관계 식별자를 확인해 주세요.');
 const {error} = await db.from('reasoning_relations').delete().eq('run_id',runId).eq('id',relationId).eq('origin','manual');
 if (missing(error)) throw setup();
 check(error);
 return {ok:true};
}

export async function requestRunRelations(db,runId) {
 if(!validId(runId))throw Error('분석 식별자를 확인해 주세요.');
 const {data,error}=await db.rpc('prm_request_relations',{p_run:runId});
 if(missing(error))throw Error('자동 관계 분석을 사용하려면 db/relation-agent.sql을 적용해 주세요.');
 check(error);
 return {status:data[0].status,error:data[0].error};
}


export async function requestRunVerification(db,runId){
 if(!validId(runId))throw Error('분석 식별자를 확인해 주세요.');
 const {data,error}=await db.rpc('prm_request_verification',{p_run:runId});
 if(missing(error))throw Error('근거 검증을 사용하려면 db/relation-verification.sql을 적용해 주세요.');
 check(error);
 return {status:data,error:null};
}
