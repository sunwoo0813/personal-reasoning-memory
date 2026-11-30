import {structuredCall} from './analysis.js';
import {checkDatabaseError as check} from './db.js';
import {compareDecisionNodes} from './decision-flow.js';
import {loadDecisionMap} from './project-decisions.js';

const isId=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const suggestionsUnavailable=error=>['42P01','PGRST202','PGRST205'].includes(error?.code);
const read=({data,error})=>{check(error);return data};
const usable=node=>node&&!['rejected','deferred','superseded','resolved'].includes(node.state)&&!!node.source.ref?.quote?.trim();
const targetTypes={decision:'REVISES',hypothesis:'REVISES',open_question:'RESOLVES'};

function eligiblePair(from,to,consumed){
 return usable(from)&&usable(to)&&from.type==='decision'&&Object.hasOwn(targetTypes,to.type)
  &&from.source.sessionId!==to.source.sessionId&&Date.parse(from.startedAt)>Date.parse(to.startedAt)&&!consumed.has(to.id);
}

function context(map){
 return {
  nodes:(map.groups||[]).flatMap(group=>group.nodes).sort(compareDecisionNodes),
  consumed:new Set((map.edges||[]).filter(edge=>['REVISES','RESOLVES'].includes(edge.type)).map(edge=>edge.to))
 };
}

export function projectSuggestionInput(map){
 const {nodes,consumed}=context(map);
 const last=nodes.findLast(node=>usable(node)&&node.type==='decision');
 if(!last)return null;
 const earlier=nodes.filter(node=>eligiblePair(last,node,consumed)).reverse().slice(0,24);
 if(!earlier.length)return null;
 const recent=nodes.filter(node=>usable(node)&&node.type==='decision'&&node.source.sessionId===last.source.sessionId).slice(-8);
 const newer=new Map(recent.map((node,i)=>['N'+(i+1),node]));
 const older=new Map(earlier.map((node,i)=>['P'+(i+1),node]));
 return {newer,older,last};
}

export async function generateProjectSuggestions(map,{call=structuredCall,model}={}){
 const input=projectSuggestionInput(map);
 if(!input)return [];
 const {newer,older}=input;
 const decode=entries=>Array.from(entries,([id,item])=>({
  id,type:item.type,topic:item.topic,text:item.text,quote:item.source.ref.quote,review_note:item.note
 }));
 const schema={type:'object',required:['suggestions'],additionalProperties:false,properties:{
  suggestions:{type:'array',maxItems:8,items:{type:'object',required:['newer','older','reason'],additionalProperties:false,properties:{
   newer:{type:'string',enum:[...newer.keys()]},older:{type:'string',enum:[...older.keys()]},reason:{type:'string'}
  }}}
 }};
 const {result}=await call({stage:'suggest_project_decision_changes',model,schema,
  inputData:{new_decisions:decode(newer),prior_records:decode(older)},
  instructions:`Compare the newest session's user decisions with records from earlier sessions in the SAME project. Suggest an older hypothesis/decision only when the new user decision supersedes it on the same concrete issue. Suggest an older open_question only when the new user decision actually resolves it. Shared keywords, parallel options, repeated decisions, partial answers and assistant ideas are insufficient. Use the exact user quotes as primary evidence; review notes can clarify what the user meant. If the quotes do not support the change, omit it. Return an empty list when uncertain. Return at most one suggestion per older record. In one Korean sentence of at most 120 characters, describe what changed or what answered the earlier question. Paraphrase without repeating the quotes, which the app already displays alongside the reason. Never invent an intervening fact or generalize beyond the supplied records.`});
 if(!Array.isArray(result?.suggestions)||result.suggestions.length>8)throw Error('변경 제안 형식이 올바르지 않아요.');
 const targets=new Set();
 return result.suggestions.map(candidate=>{
  const from=newer.get(candidate?.newer),to=older.get(candidate?.older);
  const reason=typeof candidate?.reason==='string'?candidate.reason.trim():'';
  if(!from||!to||!reason||[...reason].length>500||targets.has(to.id))throw Error('제안에 유효하지 않은 대상 또는 이유가 있어요.');
  targets.add(to.id);
  return {from:from.source.objectId,to:to.source.objectId,type:targetTypes[to.type],reason};
 });
}

export async function processProjectSuggestions(db,job,worker,{call=structuredCall}={}){
 const finish=async(candidates,error)=>read(await db.rpc('prm_finish_project_suggestions',{
  p_project:job.project_id,p_worker:worker,p_revision:job.revision,p_candidates:candidates,p_error:error
 }));
 try{
  const map=await loadDecisionMap(db,job.project_id);
  if(!map.available)throw Error('의사결정 지도 DB를 적용해 주세요.');
  const input=projectSuggestionInput(map);
  let candidates=[];
  if(input){
   const run=read(await db.from('analysis_runs').select('model').eq('id',input.last.source.runId).single());
   candidates=await generateProjectSuggestions(map,{model:run.model==='synthetic-demo'?undefined:run.model,call});
  }
  return {status:await finish(candidates,null)};
 }catch(error){
  const message=error.message.slice(0,1000);
  return {status:await finish([],message),error:message};
 }
}

export async function loadProjectSuggestions(db,projectId){
 if(!isId(projectId))throw Error('프로젝트를 확인해 주세요.');
 const [job,rows]=await Promise.all([
  db.from('project_decision_suggestion_jobs').select('status').eq('project_id',projectId).maybeSingle(),
  db.from('project_decision_suggestions').select('id,from_object_id,to_object_id,type,reason')
   .eq('project_id',projectId).eq('status','pending').order('created_at',{ascending:false}).order('id').limit(100)
 ]);
 if(suggestionsUnavailable(job.error)||suggestionsUnavailable(rows.error))return {available:false};
 const status=read(job)?.status??null;
 const pending=read(rows);
 if(!pending.length)return {available:true,status,suggestions:[]};
 const map=await loadDecisionMap(db,projectId);
 const {nodes,consumed}=context(map);
 const byObject=new Map(nodes.map(node=>[node.source.objectId,node]));
 const suggestions=pending.flatMap(row=>{
  const from=byObject.get(row.from_object_id),to=byObject.get(row.to_object_id);
  if(!eligiblePair(from,to,consumed))return [];
  return [{id:row.id,type:row.type,reason:row.reason,from,to,
   canApprove:!!(from.confirmed&&to.confirmed&&from.source.trailId&&to.source.trailId)}];
 }).slice(0,12);
 return {available:true,status,suggestions};
}

export async function requestProjectSuggestions(db,projectId){
 if(!isId(projectId))throw Error('프로젝트를 확인해 주세요.');
 const response=await db.rpc('prm_request_project_suggestions',{p_project:projectId,p_changed:false});
 if(suggestionsUnavailable(response.error))throw Error('변경 제안을 사용하려면 db/project-decision-suggestions.sql을 적용해 주세요.');
 return {status:read(response)};
}

export async function reviewProjectSuggestion(db,projectId,id,action){
 if(![projectId,id].every(isId)||!['approved','dismissed'].includes(action))throw Error('처리할 제안을 확인해 주세요.');
 let fromTrail=null,toTrail=null;
 if(action==='approved'){
  const row=read(await db.from('project_decision_suggestions').select('status,from_object_id,to_object_id')
   .eq('project_id',projectId).eq('id',id).single());
  if(row.status==='pending'){
   const {nodes,consumed}=context(await loadDecisionMap(db,projectId));
   const from=nodes.find(item=>item.source.objectId===row.from_object_id),to=nodes.find(item=>item.source.objectId===row.to_object_id);
   if(!eligiblePair(from,to,consumed))throw Error('지도 기록이나 연결 상태가 바뀌었어요. 변경 제안을 다시 불러와 주세요.');
   fromTrail=from.source.trailId;toTrail=to.source.trailId;
   if(!from.confirmed||!to.confirmed||!fromTrail||!toTrail)throw Error('두 기록을 세션 Trail에서 먼저 확인해 주세요.');
  }
 }
 const response=await db.rpc('prm_review_project_suggestion',{p_project:projectId,p_suggestion:id,p_action:action,
  p_from_trail:fromTrail,p_to_trail:toTrail});
 if(response.error?.code==='23505')throw Error('이전 기록에 이미 변경 연결이 있어요.');
 return {changeId:read(response)};
}
