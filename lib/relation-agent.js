import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {inputHash,structuredCall} from './analysis.js';
import {assertEvidenceSpan,relationEvidenceCatalog} from './evidence-grounding.js';
import {relationLabels} from './relation-types.js';

export const RELATION_VERSION='relation-agent-v1';
const types=Object.keys(relationLabels);
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});

export function prepareRelationInput(episodes,events,model){
 const order=new Map(events.map((event,index)=>[event.id,index]));
 const objects=[...episodes].sort((a,b)=>a.sequence-b.sequence).flatMap(episode=>
  [...episode.reasoning_objects].sort((a,b)=>a.id.localeCompare(b.id)).map(item=>{
   const refs=[...item.object_evidence_links].sort((a,b)=>a.id.localeCompare(b.id));
   const explicit=refs.some(ref=>ref.field==='question'&&order.has(ref.event_id));
   const position=Math.min(Infinity,...refs.map(ref=>order.get(ref.event_id)??Infinity));
   return {...item,refs,explicit,position,episode:episode.sequence,topic:episode.title};
  }));
 if(objects.length>150)throw Error('관계 분석의 사고 요소 한도(150개)를 초과했어요.');
 if(objects.length<2)return {objects,units:[],events,model,inputHash:inputHash([RELATION_VERSION,model,objects.map(item=>item.id)])};
 const units=relationEvidenceCatalog(events,objects.flatMap(item=>item.refs));
 if(units.length>500)throw Error('관계 분석의 원문 구간 한도(500개)를 초과했어요. 세션을 나누어 분석해 주세요.');
 const lowId=new Map(objects.map((item,i)=>['R'+(i+1),item]));
 const lowEvidence=new Map(units.map((unit,i)=>['E'+(i+1),unit]));
 const input={
  objects:[...lowId].map(([id,item])=>({id,episode:item.episode,topic:item.topic,type:item.type,
   speaker:item.speaker,order:Number.isFinite(item.position)?item.position+1:null,text:item.text,
   existing_quotes:item.refs.map(ref=>({event_order:(order.get(ref.event_id)??-1)+1,field:ref.field,quote:ref.quote}))})),
  sources:[...lowEvidence].map(([id,unit])=>({id,event_order:order.get(unit.event_id)+1,field:unit.field,
   speaker:unit.source_speaker,quote:unit.quote}))
 };
 if(JSON.stringify(input).length>180000)throw Error('관계 분석 입력 한도(18만 자)를 초과했어요. 세션을 나누어 분석해 주세요.');
 return {objects,units,events,model,lowId,lowEvidence,input,inputHash:inputHash([RELATION_VERSION,model,[...lowId.values()].map(x=>x.id),units,input])};
}

function validator(context,response){
 if(!response||Object.keys(response).length!==1||!Array.isArray(response.relations)||response.relations.length>8)throw Error('Expected up to eight relations.');
 const keys=new Set();
 return response.relations.map(item=>{
  if(!item||Object.keys(item).length!==5)throw Error('A relation has invalid fields.');
  const from=context.lowId?.get(item.from),to=context.lowId?.get(item.to),unit=context.lowEvidence?.get(item.evidence_id);
  if(!from||!to||from===to||!unit||!types.includes(item.type))throw Error('Use two different object IDs and one evidence ID from the supplied lists.');
  if(typeof item.explanation!=='string'||!item.explanation.trim()||item.explanation.trim().length>500)throw Error('A relation needs a short explanation.');
  if(item.type==='REVISES'&&(![from,to].every(object=>object.speaker==='user'&&object.explicit&&['hypothesis','decision'].includes(object.type))
      ||from.position<to.position||unit.field!=='question'||from.type!=='decision')){
   throw Error('REVISES must point from a newer explicit user decision to an earlier user hypothesis or decision, with evidence from a user statement.');
  }
  const [a,b]=item.type==='CONTRADICTS'?[from.id,to.id].sort():[from.id,to.id];
  const key=[a,b,item.type].join(':');
  if(keys.has(key))throw Error('Do not return duplicate relationships.');
  keys.add(key);
  assertEvidenceSpan(unit,context.events);
  return {from_id:a,to_id:b,type:item.type,explanation:item.explanation.trim(),event_id:unit.event_id,field:unit.field,quote:unit.quote};
 });
}

const INSTRUCTIONS=`Propose up to eight grounded reasoning relationships between objects in this analysis run, including across episodes when warranted.
SUPPORTS goes from supporting evidence or reasoning to what it supports. Mere topical overlap is insufficient.
CONTRADICTS requires substantive conflict about the same claim and conditions, not two alternative options.
REVISES goes from the newer explicit user decision to the earlier user hypothesis or decision that it replaces. Require wording which actually indicates a prior position was superseded. A later decision, search, visit, alternative, or assistant suggestion alone is not evidence of replacement.
Pick one supplied evidence ID that directly supports the connection itself. Do not output quotations, invent IDs, attribute an AI suggestion to the user, or infer causality from order. Return an empty array if no connection has sufficient evidence. Briefly explain each connection in Korean.`;

const GraphState=Annotation.Root({
 attempt:Annotation(), answer:Annotation(), feedback:Annotation(), result:Annotation()
});

export async function runRelationGraph(context,{call=structuredCall,checkpoint,onUsage=async()=>{}}={}){
 if(checkpoint){
  if(checkpoint.version!==RELATION_VERSION||checkpoint.input_hash!==context.inputHash)throw Error('저장된 관계 분석의 입력이 달라졌어요. 새 분석을 시작해 주세요.');
  return {checkpoint,candidates:validator(context,checkpoint.response)};
 }
 if(context.objects.length<2||context.units.length===0){
  return {checkpoint:{version:RELATION_VERSION,input_hash:context.inputHash,response:{relations:[]}},candidates:[]};
 }
 const ids={type:'string',enum:[...context.lowId.keys()]};
 const schema=object({relations:{type:'array',maxItems:8,items:object({
  from:ids,to:ids,type:{type:'string',enum:types},explanation:{type:'string'},
  evidence_id:{type:'string',enum:[...context.lowEvidence.keys()]}
 })}});
 const graph=new StateGraph(GraphState)
  .addNode('relation_agent',async state=>{
   const response=await call({stage:'propose_run_relations',schema,inputData:context.input,model:context.model,
    instructions:INSTRUCTIONS+(state.feedback?'\nCorrect the prior validation failure: '+state.feedback:'')});
   await onUsage(response.usage||{});
   return {attempt:state.attempt+1,answer:response.result};
  })
  .addNode('check_relation_output',state=>{
   try{return {result:validator(context,state.answer),feedback:''}}
   catch(error){
    if(state.attempt>=2)throw Error('관계 후보 검증에 실패했어요. '+error.message);
    return {feedback:error.message};
   }
  })
  .addEdge(START,'relation_agent')
  .addEdge('relation_agent','check_relation_output')
  .addConditionalEdges('check_relation_output',state=>state.feedback?'relation_agent':END,['relation_agent',END])
  .compile();
 const value=await graph.invoke({attempt:0,feedback:''});
 return {checkpoint:{version:RELATION_VERSION,input_hash:context.inputHash,response:value.answer},candidates:value.result};
}
