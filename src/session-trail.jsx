'use client';

import {useEffect,useRef,useState} from 'react';
import {objectLabels,speakerLabels} from '../lib/analysis-view';
import {relationLabels,supportLabels,gapLabels} from '../lib/relation-types';
import {relationRequest} from './run-relations';

const reviewLabels={accepted:'확인',corrected:'보완',rejected:'거절',deferred:'보류'};
const formatTime=value=>new Date(value).toLocaleString('ko-KR',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});

function itemLabel(item){
 if(item.kind==='gap')return gapLabels[item.type];
 if(item.kind==='relation')return relationLabels[item.type]+' · '+supportLabels[item.verdict];
 return [objectLabels[item.type],speakerLabels[item.speaker]].filter(Boolean).join(' · ');
}

function TrailSources({sources,onSource,prefix='원문'}){
 return <div className="trail-sources">{sources.map((ref,index)=><button key={index} type="button" className="text-button"
  onClick={event=>onSource({...ref,id:'trail-source-'+ref.event_id+'-'+index},event.currentTarget)}>
  {prefix} {sources.length>1?index+1+' ':''}보기
 </button>)}</div>;
}

function ReviewEditor({item,reviews,onSave}){
 const [action,setAction]=useState('accepted'),[note,setNote]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
 const request=useRef(null);
 const latest=reviews.at(-1);
 async function submit(event){
  event.preventDefault();
  if(busy)return;
  if(!request.current)request.current=crypto.randomUUID();
  setBusy(true);
  setError('');
  setSaved(false);
  try{
   await onSave(item,{action,note,requestId:request.current});
   setNote('');
   setSaved(true);
   request.current=null;
  }catch(error){setError(error.message)}
  finally{setBusy(false)}
 }
 function change(value,set){request.current=null;setSaved(false);set(value)}
 return <details className="trail-review-editor">
  <summary>{latest?'내 검토 · '+reviewLabels[latest.action]:'검토 기록 남기기'}</summary>
  {latest&&<ol className="trail-review-history">{[...reviews].reverse().map(review=><li key={review.id}>
   <strong>{reviewLabels[review.action]}</strong> · <time dateTime={review.created_at}>{formatTime(review.created_at)}</time>
   {review.note&&<p>{review.note}</p>}
  </li>)}</ol>}
  <form onSubmit={submit} aria-label="내 검토 남기기">
   <fieldset disabled={busy}>
    <label className="field">검토 상태<select value={action} onChange={event=>change(event.target.value,setAction)}>
     {Object.entries(reviewLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
    </select></label>
    <label className="field">사후 메모{action==='corrected'?' (필수)':''}<textarea rows={2} maxLength={1000} value={note}
     required={action==='corrected'} onChange={event=>change(event.target.value,setNote)}/></label>
    <button type="submit" className="button secondary" disabled={action==='corrected'&&!note.trim()}>{busy?'저장 중…':'검토 저장'}</button>
   </fieldset>
   {saved&&<p role="status">검토를 저장했어요.</p>}
   {error&&<p role="alert">{error}</p>}
  </form>
 </details>;
}

function TrailItem({item,byId,reviews,onSource,onSave}){
 const from=byId.get(item.from),to=byId.get(item.to),anchor=byId.get(item.object_id);
 return <article className="trail-item">
  <strong>{itemLabel(item)}</strong>
  {item.kind==='relation'&&from&&to&&<p className="trail-endpoints">
   {item.type==='REVISES'?<>{to.text} → {from.text}</>:<>{from.text} {item.type==='CONTRADICTS'?'↔':'→'} {to.text}</>}
  </p>}
  {anchor&&<p className="activity-muted">{anchor.text}</p>}
  <p>{item.text}</p>
  {item.question&&<p className="trail-question">{item.question}</p>}
  <TrailSources sources={item.sources} onSource={onSource} prefix={item.kind==='gap'?'검토한 원문':'원문'}/>
  {item.verification_note&&<details><summary>AI의 근거 판정 이유</summary>
   <p>{item.verification_note}</p>
   <TrailSources sources={item.checked_sources} onSource={onSource} prefix="검토한 원문"/>
  </details>}
  <ReviewEditor item={item} reviews={reviews} onSave={onSave}/>
 </article>;
}

export default function SessionTrail({runId,verification,onSource}){
 const [data,setData]=useState(null),[selected,setSelected]=useState(''),[error,setError]=useState(''),
  [revision,setRevision]=useState(0),[busy,setBusy]=useState(false);
 const active=Boolean(verification);
 const selectedRef=useRef('');
 const base='/api/analysis/'+runId+'/trail';
 useEffect(()=>{
  if(!active)return;
  const controller=new AbortController();
  let timer;
  async function load(){
   try{
    const response=await relationRequest(base+(selected?'?version='+encodeURIComponent(selected):''),{signal:controller.signal});
    if(controller.signal.aborted)return;
    setData(response);
    setError('');
    if(['queued','processing'].includes(response.job?.status))timer=setTimeout(load,2500);
   }catch(error){if(!controller.signal.aborted)setError(error.message)}
  }
  load();
  return ()=>{controller.abort();clearTimeout(timer)};
 },[base,selected,revision,active,verification?.status]);

 async function request(){
  setBusy(true);
  setError('');
  try{
   await relationRequest(base+'/job',{method:'POST'});
   setRevision(value=>value+1);
  }catch(error){setError(error.message)}finally{setBusy(false)}
 }
 async function review(item,values){
  const trailId=data.trail.id;
  const statusVersion=selectedRef.current;
  const saved=await relationRequest(base+'/review',{method:'POST',body:{...values,trailId,kind:item.kind,targetId:item.id}});
  if(selectedRef.current!==statusVersion)return;
  setData(current=>current?.trail?.id!==trailId||current.reviews.some(review=>review.id===saved.id)
   ?current:{...current,reviews:[...current.reviews,saved]});
  setRevision(value=>value+1);
 }
 if(!active||(data?.available===false&&!error))return null;
 const status=data?.job?.status,trail=data?.trail;
 const byId=new Map((trail?.content.items||[]).map(item=>[item.id,item]));
 const reviews=new Map();
 for(const entry of data?.reviews||[]){
  const key=entry.target_kind+':'+entry.target_id;
  reviews.set(key,[...(reviews.get(key)||[]),entry]);
 }
 const draw=item=><TrailItem key={item.id} item={item} byId={byId}
  reviews={reviews.get(item.kind+':'+item.id)||[]} onSource={onSource} onSave={review}/>;
 const relations=trail?.content.items.filter(item=>item.kind==='relation')||[];
 const gaps=trail?.content.items.filter(item=>item.kind==='gap')||[];
 return <section className="session-trail" aria-labelledby="session-trail-title">
  <h2 id="session-trail-title">세션 Trail</h2>
  {error&&<p role="alert">{error} <button type="button" className="text-button" onClick={()=>setRevision(value=>value+1)}>다시 불러오기</button></p>}
  {status==='queued'&&<p role="status">Trail 생성 대기 중</p>}
  {status==='processing'&&<p role="status">확인된 기록을 하나의 흐름으로 모으고 있어요…</p>}
  {status==='failed'&&<details><summary>Trail 생성 실패 · 이유 보기</summary><p>{data.job.error}</p></details>}
  {data&&(!status||status==='failed')&&verification.status==='complete'&&<button type="button" className="button secondary" disabled={busy} onClick={request}>
   {status==='failed'?'Trail 다시 시도':'Trail 만들기'}
  </button>}
  {data?.versions?.length>1&&<label className="field trail-versions">Trail 버전<select value={selected} onChange={event=>{
   selectedRef.current=event.target.value;
   setSelected(event.target.value);
   setData(previous=>({...previous,trail:null,reviews:[]}));
  }}>
   <option value="">최신 버전</option>
   {data.versions.map((version,index)=><option key={version.id} value={version.id}>버전 {data.versions.length-index} · {formatTime(version.created_at)}</option>)}
  </select></label>}
  {trail&&<div key={trail.id}>
   {(status==='queued'||status==='processing'||verification.status!=='complete')&&<p className="activity-muted">이전 Trail · 새 검증 결과를 기다리는 중</p>}
   {trail.content.overview.length>0&&<section className="trail-overview"><h3>한눈에 보는 흐름</h3><ul>
    {trail.content.overview.map(id=>{
     const item=byId.get(id);
     return item&&<li key={id}><strong>{itemLabel(item)}</strong> · {item.text}<TrailSources sources={item.sources} onSource={onSource}/></li>;
    })}
   </ul></section>}
   <details className="trail-group"><summary>시간순 조사와 사고 요소</summary><ol>
    {trail.content.episodes.map(episode=><li key={episode.id}><h3>{episode.title}</h3>
     {episode.goal&&<p>{episode.goal}</p>}
     {episode.object_ids.map(id=>byId.get(id)).filter(Boolean).map(draw)}
    </li>)}
   </ol></details>
   <details className="trail-group" open><summary>판단 변화와 관계 · {relations.length}개</summary>
    {relations.length?relations.map(draw):<p>표시할 관계가 없어요.</p>}
   </details>
   <details className="trail-group" open><summary>확인할 부분 · {gaps.length}개</summary>
    {gaps.length?gaps.map(draw):<p>기록에서 확인할 부분을 찾지 못했어요.</p>}
   </details>
  </div>}
 </section>;
}
