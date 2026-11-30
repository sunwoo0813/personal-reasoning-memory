'use client';

import {useEffect,useRef,useState} from 'react';
import {activityLabels} from '../lib/activity-view';
import {objectLabels} from '../lib/analysis-view';
import {relationLabels, relationFieldLabels, relationSourceFields, exactRelationQuote, supportLabels, gapLabels} from '../lib/relation-types';

export async function relationRequest(url, {method='GET', signal, body}={}) {
 const response=await fetch(url,{method,signal,cache:'no-store',
  ...(method!=='GET'?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body??{})}:{})});
 const data=await response.json();
 if(!response.ok)throw Error(data.error || '관계 기록을 처리하지 못했어요.');
 return data;
}

export function useRunRelations(run){
 const [state,setState]=useState({available:null,relations:[],error:'',agentAvailable:false,job:null,verificationAvailable:false,verificationJob:null,reviews:[],gaps:[]});
 const [revision,reload]=useState(0);
 const generation=useRef(0);
 function refresh(){
  generation.current++;
  reload(value=>value+1);
 }
 useEffect(()=>{
  if(run.status!=='complete')return;
  const controller=new AbortController(),version=generation.current;
  let timer;
  async function update(){
   try{
    const data=await relationRequest('/api/analysis/'+run.id+'/relations',{signal:controller.signal});
    if(controller.signal.aborted||version!==generation.current)return;
    setState({available:data.available===true,relations:data.relations||[],agentAvailable:data.agentAvailable===true,job:data.job,error:'',
     verificationAvailable:data.verificationAvailable===true,verificationJob:data.verificationJob,reviews:data.reviews||[],gaps:data.gaps||[]});
    if([data.job,data.verificationJob].some(job=>['queued','processing'].includes(job?.status)))timer=setTimeout(update,2500);
   }catch(error){
    if(!controller.signal.aborted&&version===generation.current)setState(previous=>({...previous,error:error.message}));
   }
  }
  update();
  return ()=>{controller.abort();clearTimeout(timer)};
 },[run.id,run.status,revision]);
 return {
  ...state,
  add(relation){
   setState(previous=>({...previous,relations:[...previous.relations,relation]}));
   refresh();
  },
  remove(id){
   setState(previous=>({...previous,relations:previous.relations.filter(item=>item.id!==id)}));
   refresh();
  },
  async request(){
   const job=await relationRequest('/api/analysis/'+run.id+'/relations/job',{method:'POST'});
   setState(previous=>({...previous,job,error:''}));
   refresh();
  },
  async requestVerification(){
   const verificationJob=await relationRequest('/api/analysis/'+run.id+'/relations/verification',{method:'POST'});
   setState(previous=>({...previous,verificationJob,error:''}));
   refresh();
  },
  retry:refresh
 };
}

export function RelationJobStatus({relations,synthetic}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 if(!relations.agentAvailable)return null;
 if(synthetic)return <p className="analysis-note">예시 회고예요. AI가 찾은 관계를 보려면 다시 분석을 시작하세요.</p>;
 const {job}=relations;
 async function request(){
  setBusy(true);
  setError('');
  try{await relations.request()}catch(error){setError(error.message)}finally{setBusy(false)}
 }
 const count=relations.relations.filter(item=>item.origin==='agent').length;
 return <div className="relation-job">
  {job?.status==='queued'?<p role="status">AI 관계 분석 대기 중</p>
   :job?.status==='processing'?<p role="status">AI가 사고 요소와 원문에서 관계를 찾고 있어요…</p>
   :job?.status==='complete'?<p role="status">{count?`AI가 제안한 관계 ${count}개`:'새로 추가된 AI 관계 후보가 없어요.'}</p>
   :<>
    {job?.status==='failed'&&<><p role="status">AI 관계 분석을 완료하지 못했어요.</p>
     <details><summary>실패 이유</summary><p>{job.error}</p></details></>}
    <button type="button" className="button secondary" disabled={busy} onClick={request}>
     {job?.status==='failed'?'관계 분석 다시 시도':'AI 관계 분석'}
    </button>
   </>}
  {error&&<p role="alert">{error}</p>}
 </div>;
}

export function VerificationPanel({relations,onSource,onJump}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 if(!relations.verificationAvailable||relations.job?.status!=='complete')return null;
 const status=relations.verificationJob?.status;
 async function verify(){
  setBusy(true);
  setError('');
  try{await relations.requestVerification()}catch(error){setError(error.message)}finally{setBusy(false)}
 }
 const pending=['queued','processing'].includes(status);
 const unverified=relations.relations.some(relation=>relation.support_status==='unverified');
 return <section className="verification-panel" aria-labelledby="verification-title">
  <h3 id="verification-title">관계 근거 검증</h3>
  {pending?<p role="status">{status==='queued'?'근거 검증 대기 중':'AI가 관계와 원문을 대조하고 있어요…'}</p>
   :status==='failed'?<p role="status">근거 검증을 완료하지 못했어요.</p>
   :status==='complete'?<p role="status">원문 대조 완료 · 확인할 부분 {relations.gaps.length}개</p>:null}
  {status==='failed'&&<details><summary>실패 이유</summary><p>{relations.verificationJob.error}</p></details>}
  {!pending&&(status!=='complete'||unverified)&&<button type="button" className="button secondary" onClick={verify} disabled={busy}>
   {status==='failed'?'근거 검증 다시 시도':status==='complete'?'새 관계까지 검증':'근거 검증 시작'}
  </button>}
  {error&&<p role="alert">{error}</p>}
  {relations.gaps.length>0&&<>
   <h4>기록에서 더 확인할 부분</h4>
   <ul className="object-relation-list">{relations.gaps.map(gap=><li key={gap.id}>
    <strong>{gapLabels[gap.gap_type]}</strong>
    <p>{gap.description}</p>
    <p>{gap.question_to_user}</p>
    <div className="relation-actions">
     <button type="button" className="text-button" onClick={()=>onJump(gap.object_id)}>관련 사고 요소 보기</button>
     <CheckedSources sources={gap.checked_sources} onSource={onSource}/>
    </div>
   </li>)}</ul>
  </>}
 </section>;
}

function CheckedSources({sources,onSource}){
 return (sources||[]).map((source,index)=><button type="button" className="text-button" key={index}
  onClick={event=>onSource({...source,id:'checked-'+source.event_id+'-'+index},event.currentTarget)}>
  검토한 원문 {index+1} 보기
 </button>);
}

function optionText(item){
 return [item.topic,objectLabels[item.type],item.text.length>125?item.text.slice(0,125)+'…':item.text].join(' · ');
}

export function RelationEditor({runId,from,items,onSave,onCancel}){
 const [toId,setToId]=useState('');
 const [type,setType]=useState('SUPPORTS');
 const [explanation,setExplanation]=useState('');
 const [sources,setSources]=useState(null);
 const [sourceError,setSourceError]=useState('');
 const [sourceRevision,reloadSources]=useState(0);
 const [eventId,setEventId]=useState('');
 const [snapshot,setSnapshot]=useState(null);
 const [snapshotError,setSnapshotError]=useState('');
 const [snapshotRevision,reloadSnapshot]=useState(0);
 const [field,setField]=useState('');
 const [quote,setQuote]=useState('');
 const [error,setError]=useState('');
 const [saving,setSaving]=useState(false);
 const heading=useRef(null),original=useRef(null);

 useEffect(()=>{
  heading.current?.scrollIntoView?.({block:'nearest'});
  heading.current?.focus();
 },[]);

 useEffect(()=>{
  const controller=new AbortController();
  setSourceError('');
  relationRequest('/api/analysis/'+runId+'/relation-sources',{signal:controller.signal})
   .then(data=>{if(!controller.signal.aborted)setSources(data)})
   .catch(error=>{if(!controller.signal.aborted)setSourceError(error.message)});
  return ()=>controller.abort();
 },[runId,sourceRevision]);

 useEffect(()=>{
  if(!eventId)return;
  const controller=new AbortController();
  relationRequest('/api/analysis/'+runId+'/source/'+eventId,{signal:controller.signal})
   .then(data=>{
    if(controller.signal.aborted)return;
    setSnapshot(data);
    setField(relationSourceFields(data)[0]?.[0]||'');
   }).catch(error=>{if(!controller.signal.aborted)setSnapshotError(error.message)});
  return ()=>controller.abort();
 },[runId,eventId,snapshotRevision]);

 function selectEvent(id){
  setEventId(id);
  setSnapshot(null);
  setSnapshotError('');
  setField('');
  setQuote('');
 }
 const fields=relationSourceFields(snapshot);
 const originalText=fields.find(([key])=>key===field)?.[1]||'';
 const other=items.find(item=>item.id===toId);
 const exactQuote=quote.length<=2000?exactRelationQuote(originalText,quote):'';
 const canSave=!!(other&&explanation.trim()&&exactQuote&&exactQuote.length<=2000);

 function copyQuote(){
  const input=original.current;
  const selected=input.value.slice(input.selectionStart,input.selectionEnd).trim();
  if(!selected||selected.length>2000){setError('원문에서 2,000자 이내의 문장을 선택해 주세요.');return;}
  setQuote(selected);
  setError('');
 }

 async function submit(event){
  event.preventDefault();
  if(!canSave||saving)return;
  setSaving(true);
  setError('');
  try{
   const relation=await relationRequest('/api/analysis/'+runId+'/relations',{
    method:'POST',body:{fromId:from.id,toId,type,explanation,evidence:{eventId,field,quote:exactQuote}}
   });
   onSave(relation);
  }catch(error){setError(error.message)}
  finally{setSaving(false)}
 }

 return <section className="relation-editor" aria-labelledby="relation-editor-title">
  <h3 id="relation-editor-title" ref={heading} tabIndex={-1}>관계 추가</h3>
  <form onSubmit={submit}>
   <fieldset disabled={saving}>
    <p><strong>시작 요소</strong> · {from.text}</p>
    <div className="relation-form-grid">
     <label className="field">연결할 사고 요소<select required value={toId} onChange={event=>setToId(event.target.value)}>
      <option value="">같은 분석에서 선택</option>
      {items.filter(item=>item.id!==from.id).map(item=><option key={item.id} value={item.id}>{optionText(item)}</option>)}
     </select></label>
     <label className="field">관계 유형<select value={type} onChange={event=>setType(event.target.value)}>
      {Object.entries(relationLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
     </select></label>
    </div>
    {other&&<p className="activity-muted">{type==='CONTRADICTS'?'두 요소가 서로 충돌하는 관계입니다.':type==='REVISES'?'시작 요소가 새 판단이고, 연결할 요소가 이전 판단입니다.':'시작 요소가 근거이고, 연결할 요소가 그 근거를 받는 판단입니다.'}</p>}
    <label className="field">연결 이유<textarea required maxLength={500} value={explanation} onChange={event=>setExplanation(event.target.value)} placeholder="이 두 요소를 어떤 이유로 연결하나요?"/></label>
    {sourceError?<div role="alert">{sourceError} <button type="button" className="text-button" onClick={()=>reloadSources(value=>value+1)}>원문 목록 다시 불러오기</button></div>
     :!sources?<p role="status">선택할 원문을 불러오고 있어요…</p>
     :<label className="field">관계의 근거 원문<select required value={eventId} onChange={event=>selectEvent(event.target.value)}>
      <option value="">분석에 사용된 활동 선택</option>
      {sources.map(item=><option key={item.event_id} value={item.event_id}>{item.position} · {activityLabels[item.kind]||'활동'}{(item.title||item.source)?' · '+(item.title||item.source):''}</option>)}
     </select></label>}
    {snapshotError?<div role="alert">{snapshotError} <button type="button" className="text-button" onClick={()=>{setSnapshotError('');reloadSnapshot(value=>value+1)}}>원문 다시 불러오기</button></div>
     :eventId&&!snapshot?<p role="status">원문을 불러오고 있어요…</p>
     :snapshot&&!fields.length?<p>선택한 활동에 인용할 본문이 없어요.</p>
     :fields.length>0&&<>
      <label className="field">원문의 항목<select value={field} onChange={event=>{setField(event.target.value);setQuote('')}}>
       {fields.map(([key])=><option key={key} value={key}>{relationFieldLabels[key]}</option>)}
      </select></label>
      <label className="field">저장된 원문<textarea ref={original} rows={5} value={originalText} readOnly/></label>
      <button type="button" className="text-button" onClick={copyQuote}>선택한 문장을 인용</button>
      <label className="field">관계 근거 인용<textarea required rows={2} value={quote} maxLength={2000} onChange={event=>setQuote(event.target.value)} placeholder="위 원문에서 선택하거나 그대로 붙여넣으세요."/></label>
      {quote&&(!exactQuote||exactQuote.length>2000)&&<p className="analysis-error">원문과 동일한 문장을 입력해 주세요.</p>}
     </>}
    {error&&<p className="analysis-error" role="alert">{error}</p>}
    <div className="relation-actions"><button className="button" disabled={!canSave}>{saving?'저장 중…':'관계 저장'}</button>
     <button type="button" className="button secondary" onClick={onCancel}>취소</button></div>
   </fieldset>
  </form>
 </section>;
}

export function ObjectRelations({item,items,relations,reviews=[],onAdd,onSource,onJump,onDelete,deleting}){
 const related=relations.filter(relation=>relation.from_reasoning_id===item.id||relation.to_reasoning_id===item.id);
 return <div className="object-relations">
  {items.length>1&&<button type="button" className="text-button" onClick={event=>onAdd(item,event.currentTarget)}>관계 추가</button>}
  {related.length>0&&<ul className="object-relation-list">{related.map(relation=>{
   const outgoing=relation.from_reasoning_id===item.id;
   const other=items.find(candidate=>candidate.id===(outgoing?relation.to_reasoning_id:relation.from_reasoning_id));
   if(!other)return null;
   const arrow=relation.relation_type==='CONTRADICTS'?'↔':outgoing?'→':'←';
   const review=reviews.find(entry=>entry.relation_id===relation.id);
   return <li key={relation.id}>
    <div className="object-relation-title">
     <strong>{relationLabels[relation.relation_type]||relation.relation_type}</strong>
     <span>{arrow}</span>
     <button type="button" className="text-button" onClick={()=>onJump(other.id)}>{other.text}</button>
    </div>
    <p>{relation.explanation}</p>
    <span className="activity-muted">{relation.origin==='manual'?'직접 추가한 관계':'AI 제안'}</span>
    <span className={'relation-verdict '+relation.support_status}>{supportLabels[relation.support_status]||'검증 대기'}</span>
    {review&&<details className="relation-review"><summary>AI가 근거를 판단한 이유</summary><p>{review.note}</p>
     <CheckedSources sources={review.checked_sources} onSource={onSource}/>
    </details>}
    <div className="relation-actions">
     {relation.relation_evidence_links.map(ref=><button key={ref.id} type="button" className="text-button" onClick={event=>onSource(ref,event.currentTarget)}>관계 근거 원문 보기</button>)}
     {relation.origin==='manual'&&<button type="button" className="text-button" disabled={!!deleting} onClick={()=>onDelete(relation.id,item.id)}>{deleting===relation.id?'삭제 중…':'관계 삭제'}</button>}
    </div>
   </li>;
  })}</ul>}
 </div>;
}
