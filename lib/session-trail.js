import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {inputHash,structuredCall} from './analysis.js';

export const TRAIL_VERSION='session-trail-v1';
const byId=(a,b)=>a.id.localeCompare(b.id);
const sources=rows=>[...(rows||[])].map(({event_id,field,quote})=>({event_id,field,quote}))
 .sort((a,b)=>a.event_id.localeCompare(b.event_id)||a.field.localeCompare(b.field)||a.quote.localeCompare(b.quote));

export function prepareTrail({run,relations,reviews,gaps}){
 const objects=[],episodes=[];
 for(const episode of [...run.episodes].sort((a,b)=>a.sequence-b.sequence)){
  const items=[...episode.reasoning_objects].sort(byId).map(item=>({
   id:item.id,kind:'object',type:item.type,text:item.text,speaker:item.speaker,episode:episode.id,
   sources:sources(item.object_evidence_links)
  }));
  episodes.push({id:episode.id,title:episode.title,sequence:episode.sequence,goal:episode.goal,object_ids:items.map(item=>item.id)});
  objects.push(...items);
 }
 const objectIds=new Set(objects.map(item=>item.id));
 const verifications=new Map(reviews.map(review=>[review.relation_id,review]));
 const joined=[...relations].sort(byId).filter(item=>objectIds.has(item.from_reasoning_id)&&objectIds.has(item.to_reasoning_id))
  .map(item=>{
   const review=verifications.get(item.id);
   return {id:item.id,kind:'relation',type:item.relation_type,text:item.explanation,
    from:item.from_reasoning_id,to:item.to_reasoning_id,verdict:review?.verdict??'unverified',
    verification_note:review?.note??null,sources:sources(item.relation_evidence_links),
    checked_sources:sources(review?.checked_sources)};
  });
 const relationIds=new Set(joined.map(item=>item.id));
 const questions=[...gaps].sort(byId).filter(item=>objectIds.has(item.object_id)&&(!item.relation_id||relationIds.has(item.relation_id)))
  .map(item=>({id:item.id,kind:'gap',type:item.gap_type,text:item.description,question:item.question_to_user,
   object_id:item.object_id,relation_id:item.relation_id,sources:sources(item.checked_sources)}));
 const content={episodes,items:[...objects,...joined,...questions]};
 const reviewable=content.items.filter(item=>item.kind==='relation'&&item.verdict==='supported'&&item.sources.length
  ||item.kind==='object'&&item.sources.length).map((item,index)=>['T'+(index+1),item]);
 const candidates=new Map(reviewable);
 const input={
  episodes:episodes.map(({sequence,title,goal})=>({sequence,title,goal})),
  entries:reviewable.map(([id,item])=>({id,kind:item.kind,type:item.type,speaker:item.speaker??null,text:item.text}))
 };
 return {content,candidates,input,model:run.model,hash:inputHash([TRAIL_VERSION,run.model,content])};
}

const GraphState=Annotation.Root({ids:Annotation()});

export async function synthesizeTrail(context,{checkpoint,call=structuredCall,onUsage=async()=>{}}={}){
 function complete(ids){
  if(!Array.isArray(ids)||ids.length>4||new Set(ids).size!==ids.length||ids.some(id=>!context.candidates.has(id))){
   throw Error('Trail 요약에 사용할 항목을 확인할 수 없어요.');
  }
  return {content:{...context.content,overview:ids.map(id=>context.candidates.get(id).id)},
   checkpoint:{version:TRAIL_VERSION,input_hash:context.hash,ids}};
 }
 if(checkpoint){
  if(checkpoint.version!==TRAIL_VERSION||checkpoint.input_hash!==context.hash)throw Error('저장된 Trail의 입력이 달라졌어요.');
  return complete(checkpoint.ids);
 }
 if(!context.candidates.size)return complete([]);
 const schema={type:'object',additionalProperties:false,required:['overview'],properties:{
  overview:{type:'array',minItems:1,maxItems:4,items:{type:'string',enum:[...context.candidates.keys()]}}
 }};
 const graph=new StateGraph(GraphState).addNode('synthesis_agent',async()=>{
  const response=await call({stage:'synthesize_session_trail',schema,model:context.model,inputData:context.input,
   instructions:'Select up to four existing entries to summarize the investigation in a useful order. Prioritize the user’s question, change in direction, decision or remaining question. A verified relation may be chosen. Do not imply assistant or source statements are the user’s decisions. Return only entry IDs, without adding new text, claims or causal links.'});
  await onUsage(response.usage||{});
  return {ids:response.result?.overview};
 }).addEdge(START,'synthesis_agent').addEdge('synthesis_agent',END).compile();
 const result=await graph.invoke({});
 return complete(result.ids);
}
