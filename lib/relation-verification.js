import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {inputHash,structuredCall,eventFields} from './analysis.js';
import {assertEvidenceSpan,relationEvidenceCatalog} from './evidence-grounding.js';
import {gapLabels} from './relation-types.js';

const VERSION='relation-verification-v1';
const verdicts=['supported','partial','unsupported'];
const gapPriority=['UNEXPLAINED_CHANGE','UNRESOLVED_CONTRADICTION','MISSING_DEPENDENCY','MISSING_RATIONALE','MISSING_EVIDENCE'];
const shape=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});

export function prepareVerification(episodes,relations,events,model){
 const order=new Map(events.map((event,i)=>[event.id,i+1]));
 const byEvent=new Map(events.map(event=>[event.id,event]));
 const originals=links=>[...links].sort((a,b)=>a.id.localeCompare(b.id)).map(link=>{
  const source=byEvent.get(link.event_id);
  if(!source||!link.quote?.trim()||!eventFields(source)[link.field]?.includes(link.quote)){
   throw Error('사고 요소 또는 관계의 인용이 분석 원문과 일치하지 않아요.');
  }
  return {event_order:order.get(link.event_id),field:link.field,quote:link.quote};
 });
 const objects=[...episodes].sort((a,b)=>a.sequence-b.sequence).flatMap(episode=>
  [...episode.reasoning_objects].sort((a,b)=>a.id.localeCompare(b.id)).map(item=>({
   id:item.id,type:item.type,speaker:item.speaker,text:item.text,episode:episode.sequence,topic:episode.title,
   evidence:originals(item.object_evidence_links)
  })));
 const byObject=new Map(objects.map((item,i)=>['O'+(i+1),item]));
 const refs=new Map([...byObject].map(([key,item])=>[item.id,key]));
 const byRelation=new Map([...relations].sort((a,b)=>a.id.localeCompare(b.id)).map((r,i)=>['R'+(i+1),r]));
 const byGapTarget=new Map();
 for(const [id,item] of byObject){
  if(['question','open_question'].includes(item.type))continue;
  byGapTarget.set(id,{object:item,relation:null});
  for(const [relationId,relation] of byRelation){
   if([relation.from_reasoning_id,relation.to_reasoning_id].includes(item.id))byGapTarget.set(relationId+':'+id,{object:item,relation});
  }
 }
 const units=byObject.size?relationEvidenceCatalog(events,[
  ...episodes.flatMap(ep=>ep.reasoning_objects.flatMap(item=>item.object_evidence_links)),
  ...relations.flatMap(item=>item.relation_evidence_links)
 ]):[];
 const bySource=new Map(units.map((unit,i)=>['S'+(i+1),unit]));
 if(byObject.size>150||byRelation.size>80||bySource.size>500)throw Error('근거 검증의 사고 요소·관계·원문 한도를 초과했어요.');
 const input={
  objects:[...byObject].map(([id,{id:objectId,...item}])=>({id,...item})),
  relations:[...byRelation].map(([id,r])=>{
   if(!refs.has(r.from_reasoning_id)||!refs.has(r.to_reasoning_id))throw Error('관계에 연결된 사고 요소를 찾을 수 없어요.');
   return {id,from:refs.get(r.from_reasoning_id),to:refs.get(r.to_reasoning_id),type:r.relation_type,
    explanation:r.explanation,evidence:originals(r.relation_evidence_links)};
  }),
  gap_targets:[...byGapTarget.keys()],
  sources:[...bySource].map(([id,unit])=>({id,event_order:order.get(unit.event_id),field:unit.field,
   speaker:unit.source_speaker,quote:unit.quote}))
 };
 if(JSON.stringify(input).length>180000)throw Error('근거 검증 입력 한도(18만 자)를 초과했어요.');
 return {input,events,byObject,byRelation,bySource,byGapTarget,model,hash:inputHash([VERSION,model,[...refs.keys()],
  [...byRelation.values()].map(r=>r.id),units,input])};
}

function validate(context,answer){
 if(!Array.isArray(answer?.reviews)||answer.reviews.length!==context.byRelation.size
    ||!Array.isArray(answer.gaps)||answer.gaps.length>8)throw Error('Review every listed relation exactly once and return at most eight gaps.');
 function sources(ids){
  if(!Array.isArray(ids)||ids.length<1||ids.length>4)throw Error('Choose one to four checked source IDs.');
  return [...new Set(ids)].map(id=>{
   const span=context.bySource.get(id);
   if(!span)throw Error('Use only source IDs from the supplied original context.');
   assertEvidenceSpan(span,context.events);
   return {event_id:span.event_id,field:span.field,quote:span.quote};
  });
 }
 const covered=new Set();
 const reviews=answer.reviews.map(review=>{
  const relation=context.byRelation.get(review?.relation);
  if(!relation||covered.has(review.relation)||!verdicts.includes(review.verdict)||!within(review.note,500)){
   throw Error('Each given relation needs one valid verdict and a short note.');
  }
  covered.add(review.relation);
  return {relation_id:relation.id,verdict:review.verdict,note:review.note.trim(),checked_sources:sources(review.checked_sources)};
 });
 const gaps=answer.gaps.map(gap=>{
  const target=context.byGapTarget.get(gap?.target);
  if(!target||!Object.hasOwn(gapLabels,gap.type)||!within(gap.description,500)||!within(gap.question,300)){
   throw Error('Choose an allowed non-question gap target from gap_targets or omit the gap.');
  }
  const {object,relation}=target;
  return {object_id:object.id,relation_id:relation?.id??null,type:gap.type,description:gap.description.trim(),
   question:gap.question.trim(),checked_sources:sources(gap.checked_sources)};
 });
 const byAnchor=new Map();
 for(const gap of gaps){
  const current=byAnchor.get(gap.object_id);
  if(!current||gapPriority.indexOf(gap.type)<gapPriority.indexOf(current.type))byAnchor.set(gap.object_id,gap);
 }
 return {reviews,gaps:[...byAnchor.values()]};
}
function within(text,limit){return typeof text==='string'&&text.trim().length>0&&text.trim().length<=limit}

const instructions=`Independently review each supplied relation against its cited evidence and original context. Determine semantic support of the relation type, direction, explanation, and speaker attribution. The existence of a verbatim quote or consecutive events is insufficient. Never treat seeing a webpage or an assistant suggestion as a user's acceptance.
Return one verdict per supplied relation: supported when the cited original genuinely supports the connection, partial when only part or the sequence is supported, unsupported when the claimed connection is not supported, contradicted, or wrongly attributed. Explain why; choose actual checked source IDs.
Separately suggest up to eight useful gaps in the available record. MISSING_EVIDENCE: a substantive claim or decision lacks evidence for its premise; MISSING_RATIONALE: the material and decision exist but their connection is unexplained; UNEXPLAINED_CHANGE: an actual change on the same issue is recorded but why it occurred is unclear; UNRESOLVED_CONTRADICTION: recorded substantive conflict without a disposition; MISSING_DEPENDENCY: the record explicitly identifies a condition necessary for a decision but its verification is missing.
Suggest at most one gap per object, preferring the most specific one. Skip routine choices or missing details that do not affect the investigation. Do not relabel the user's open questions or incomplete capture as reasoning gaps. Do not invent an earlier view, reason, or prerequisite. A gap is a review question scoped to what the checked record supports, not a claim that the user failed to think of it. Choose target exactly from gap_targets. Use O2 for an object alone or R1:O2 when the gap specifically concerns that relation and object. Do not convert an open question into a gap. Choose only source IDs that you examined. Return no gaps if none are justified, including when there are no relations. Write concise Korean notes and questions.`;

const State=Annotation.Root({attempt:Annotation(),feedback:Annotation(),answer:Annotation(),result:Annotation()});

export async function verifyRelations(context,{call=structuredCall,checkpoint,onUsage=async()=>{}}={}){
 if(checkpoint){
  if(checkpoint.version!==VERSION||checkpoint.input_hash!==context.hash)throw Error('근거 검증 입력이 바뀌었어요. 검증을 다시 실행해 주세요.');
  return {checkpoint,...validate(context,checkpoint.response)};
 }
 if(!context.byObject.size||!context.bySource.size){
  const response={reviews:[],gaps:[]};
  return {checkpoint:{version:VERSION,input_hash:context.hash,response},...validate(context,response)};
 }
 const relationIds=[...context.byRelation.keys()];
 const checked={type:'array',minItems:1,maxItems:4,items:{type:'string',enum:[...context.bySource.keys()]}};
 const str={type:'string'};
 const schema=shape({
  reviews:{type:'array',minItems:relationIds.length,maxItems:relationIds.length,items:shape({
   relation:relationIds.length?{type:'string',enum:relationIds}:str,
   verdict:{type:'string',enum:verdicts},note:str,checked_sources:checked
  })},
  gaps:{type:'array',maxItems:context.byGapTarget.size?8:0,items:shape({
   target:context.byGapTarget.size?{type:'string',enum:[...context.byGapTarget.keys()]}:str,
   type:{type:'string',enum:Object.keys(gapLabels)},description:str,question:str,checked_sources:checked
  })}
 });
 const graph=new StateGraph(State)
  .addNode('verify_and_find_gaps',async state=>{
   const answer=await call({stage:'verify_relations_and_gaps',model:context.model,schema,inputData:context.input,
    instructions:instructions+(state.feedback?'\nCorrect this validation error: '+state.feedback:'')});
   await onUsage(answer.usage||{});
   return {attempt:state.attempt+1,answer:answer.result};
  })
  .addNode('check_verdicts_and_sources',state=>{
   try{return {result:validate(context,state.answer),feedback:''}}
   catch(error){
    if(state.attempt>=2)throw Error('근거 검증 결과를 저장하지 못했어요. '+error.message);
    return {feedback:error.message};
   }
  })
  .addEdge(START,'verify_and_find_gaps').addEdge('verify_and_find_gaps','check_verdicts_and_sources')
  .addConditionalEdges('check_verdicts_and_sources',state=>state.feedback?'verify_and_find_gaps':END,['verify_and_find_gaps',END]).compile();
 const result=await graph.invoke({attempt:0,feedback:''});
 return {checkpoint:{version:VERSION,input_hash:context.hash,response:result.answer},...result.result};
}
