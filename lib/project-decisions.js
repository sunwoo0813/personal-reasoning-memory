import {checkDatabaseError as check} from './db.js';
import {canLinkDecisionFlow,compareDecisionNodes,flowTypes} from './decision-flow.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isId=value=>typeof value==='string'&&uuid.test(value);
const missing=error=>['42P01','PGRST202','PGRST205'].includes(error?.code);
const endpoint=(trailId,objectId)=>trailId+':'+objectId;
const accepted=review=>['accepted','corrected'].includes(review?.action);
export function buildDecisionMap(rows,changes,flowLinks=[]){
 const nodes=[],local=[],sessions=[];
 for(const row of rows){
  const items=row.content?.items||[];
  const episodes=new Map((row.content?.episodes||[]).map(episode=>[episode.id,episode]));
  const reviews=new Map(row.reviews.map(review=>[review.target_kind+':'+review.target_id,review]));
  sessions.push({id:row.session_id,startedAt:row.started_at});
  for(const item of items){
   if(item.kind!=='object'||item.speaker!=='user'||!['question','hypothesis','decision','open_question'].includes(item.type))continue;
   const ref=item.sources.find(source=>source.field==='question');
   if(!ref)continue;
   const episode=episodes.get(item.episode);
   const review=reviews.get('object:'+item.id);
   const confirmed=accepted(review);
   nodes.push({
    id:endpoint(row.trail_id||row.run_id,item.id),type:item.type,text:item.text,topic:episode?.title||'기타 조사',
    sequence:episode?.sequence||0,position:row.positions?.[item.id]||0,startedAt:row.started_at,confirmed,
    note:review?.note||'',state:confirmed?(item.type==='decision'?'current':item.type==='open_question'?'open':'confirmed'):
     review?.action==='rejected'?'rejected':review?.action==='deferred'?'deferred':'recorded',
    source:{sessionId:row.session_id,runId:row.run_id,trailId:row.trail_id,objectId:item.id,ref}
   });
  }
  for(const item of items.filter(item=>item.kind==='relation'&&item.type==='REVISES'&&item.verdict==='supported')){
   const review=reviews.get('relation:'+item.id);
   if(accepted(review))local.push({id:item.id,from:endpoint(row.trail_id,item.from),to:endpoint(row.trail_id,item.to),
    type:'REVISES',note:review.note||item.text,kind:review.note?'retrospective':'source',manual:false,
    source:item.sources[0]?{sessionId:row.session_id,runId:row.run_id,objectId:item.from,ref:item.sources[0]}:null});
  }
 }
 nodes.sort(compareDecisionNodes);
 const byId=new Map(nodes.map(node=>[node.id,node]));
 const edges=[],inactiveChanges=[],successor=new Map();
 function add(edge){
  const from=byId.get(edge.from),to=byId.get(edge.to);
  if(!from?.confirmed||from.type!=='decision'||!to?.confirmed||from===to)return false;
  if(edge.type==='RESOLVES'&&to.type!=='open_question'||edge.type==='REVISES'&&!['decision','hypothesis'].includes(to.type))return false;
  if(from.source.sessionId!==to.source.sessionId&&Date.parse(from.startedAt)<=Date.parse(to.startedAt))return false;
  if(from.source.sessionId===to.source.sessionId&&from.position<to.position)return false;
  if(successor.has(edge.to))return false;
  for(let key=successor.get(edge.from);key;key=successor.get(key))if(key===edge.to)return false;
  successor.set(edge.to,edge.from);
  to.state=edge.type==='RESOLVES'?'resolved':'superseded';
  edges.push(edge);
  return true;
 }
 for(const row of [...changes].reverse()){
  const edge={id:row.id,from:endpoint(row.from_trail_id,row.from_object_id),to:endpoint(row.to_trail_id,row.to_object_id),
   type:row.type,note:row.note,kind:'retrospective',manual:true,source:null};
  if(!add(edge))inactiveChanges.push(edge);
 }
 for(const edge of local)add(edge);

 const byObjectId=new Map(nodes.map(node=>[node.source.objectId,node]));
 for(const link of flowLinks){
  const from=byObjectId.get(link.from_object_id),to=byObjectId.get(link.to_object_id);
  const edge={id:link.id,from:from?.id,to:to?.id,type:link.type,note:link.note,kind:'flow',manual:true};
  if(canLinkDecisionFlow(link.type,from,to))edges.push(edge);
  else inactiveChanges.push(edge);
 }

 // A shared topic affects layout only. A connector between judgements always
 // comes from a confirmed relationship or an explicit project change.
 const parents=new Map();
 function root(topic){
  if(!parents.has(topic))parents.set(topic,topic);
  let current=topic;
  while(parents.get(current)!==current)current=parents.get(current);
  return current;
 }
 for(const edge of edges){
  const a=root(byId.get(edge.from).topic),b=root(byId.get(edge.to).topic);
  if(a!==b)parents.set(a,b);
 }
 const groups=new Map();
 for(const node of nodes){
  const key=root(node.topic);
  const group=groups.get(key)||{id:key,title:node.topic,nodes:[]};
  group.nodes.push(node);
  groups.set(key,group);
 }
 const displayed=new Set(nodes.map(node=>node.source.sessionId));
 return {
  firstSession:sessions[0]??null,lastSession:sessions.at(-1)??null,sessionCount:sessions.length,
  unchartedSessions:sessions.filter(session=>!displayed.has(session.id)),groups:[...groups.values()],edges,inactiveChanges,
  current:nodes.filter(node=>node.state==='current'),openQuestions:nodes.filter(node=>node.state==='open')
 };
}

async function paged(makeQuery){
 const rows=[];
 for(let offset=0;;offset+=200){
  const result=await makeQuery(offset,offset+199);
  if(result.error)return {error:result.error};
  rows.push(...result.data);
  if(result.data.length<200)return {data:rows};
 }
}

export async function loadDecisionMap(db,projectId){
 if(!isId(projectId))throw Error('프로젝트를 확인해 주세요.');
 const [rows,changes,flowLinks]=await Promise.all([
  paged((start,end)=>db.rpc('prm_project_decision_inputs',{p_project:projectId}).order('started_at').order('session_id').range(start,end)),
  paged((start,end)=>db.from('project_decision_changes').select('*').eq('project_id',projectId).order('created_at').order('id').range(start,end)),
  paged((start,end)=>db.from('project_decision_flow_links').select('*').eq('project_id',projectId).order('created_at').order('id').range(start,end))
 ]);
 if(missing(rows.error)||missing(changes.error))return {available:false};
 check(rows.error);
 check(changes.error);
 const flowAvailable=!missing(flowLinks.error);
 if(flowAvailable)check(flowLinks.error);
 return {available:true,flowAvailable,...buildDecisionMap(rows.data,changes.data,flowLinks.data)};
}

export async function addDecisionFlowLink(db,projectId,body){
 const {from,to,type,note}=body??{};
 if(![projectId,from,to].every(isId)||!Object.hasOwn(flowTypes,type)||
    typeof note!=='string'||!note.trim()||[...note.trim()].length>500){
  throw Error('연결 종류, 지도에 표시된 기록, 연결 이유를 확인해 주세요.');
 }
 const map=await loadDecisionMap(db,projectId);
 if(!map.flowAvailable)throw Error('분기와 되돌아가기를 사용하려면 db/decision-map-flow.sql을 적용해 주세요.');
 const nodes=map.groups.flatMap(group=>group.nodes);
 if(!canLinkDecisionFlow(type,nodes.find(node=>node.source.objectId===from),nodes.find(node=>node.source.objectId===to))){
  throw Error('이 프로젝트에서 분기는 이후 기록으로, 되돌아가기는 이전 기록으로 연결해 주세요.');
 }
 const {data,error}=await db.from('project_decision_flow_links').insert({
  project_id:projectId,from_object_id:from,to_object_id:to,type,note:note.trim()
 }).select('id').single();
 if(error?.code==='23505')throw Error(type==='BRANCH'?'선택한 기록에 이미 분기가 연결돼 있어요.':'이미 같은 되돌아가기 연결이 있어요.');
 check(error);
 return data;
}

export async function removeDecisionFlowLink(db,projectId,id){
 if(![projectId,id].every(isId))throw Error('프로젝트와 연결을 확인해 주세요.');
 const {error}=await db.from('project_decision_flow_links').delete().eq('project_id',projectId).eq('id',id);
 check(error);
 return {ok:true};
}

export async function addDecisionChange(db,projectId,body){
 const {from,to,type,note}=body??{};
 if(![projectId,from?.trailId,from?.objectId,to?.trailId,to?.objectId].every(isId)
   ||!['REVISES','RESOLVES'].includes(type)||typeof note!=='string'||!note.trim()||note.trim().length>500){
  throw Error('검토한 두 항목과 변경 이유를 입력해 주세요.');
 }
 const result=await db.rpc('prm_add_project_decision_change',{p_project:projectId,p_from_trail:from.trailId,
  p_from_object:from.objectId,p_to_trail:to.trailId,p_to_object:to.objectId,p_type:type,p_note:note.trim()});
 if(missing(result.error))throw Error('의사결정 지도를 사용하려면 db/project-decisions.sql을 적용해 주세요.');
 if(result.error?.code==='23505')throw Error('이전 항목에 이미 연결이 있어요. 기존 연결을 지운 뒤 다시 연결해 주세요.');
 check(result.error);
 return {id:result.data};
}

export async function removeDecisionChange(db,projectId,id){
 if(![projectId,id].every(isId))throw Error('프로젝트와 연결을 확인해 주세요.');
 const result=await db.from('project_decision_changes').delete().eq('project_id',projectId).eq('id',id);
 check(result.error);
 return {ok:true};
}

export async function reviewedContinuation(db,projectId,source){
 const map=await loadDecisionMap(db,projectId);
 const match=map.openQuestions?.find(item=>['sessionId','runId','trailId','objectId'].every(key=>item.source[key]===source[key]));
 if(!match)throw Object.assign(Error('열려 있는 검토된 질문을 찾을 수 없어요.'),{code:'continuation_unavailable'});
 return {text:match.text,source:match.source};
}

export async function assertLegacyQuestionOpen(db,projectId,source){
 const map=await loadDecisionMap(db,projectId);
 if(map.groups?.some(group=>group.nodes.some(node=>node.state==='resolved'
   &&node.source.runId===source.runId&&node.source.objectId===source.objectId))){
  throw Object.assign(Error('이미 해결된 질문이에요. 프로젝트 메모리를 다시 불러와 주세요.'),{code:'continuation_unavailable'});
 }
}
