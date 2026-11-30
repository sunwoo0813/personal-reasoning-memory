'use client';

import {useEffect, useRef, useState} from 'react';
import ProjectDecisionMap from './project-decision-map';
import ProjectDecisionSuggestions from './project-decision-suggestions';
import {FiArrowRight, FiBookOpen, FiChevronDown, FiChevronRight, FiClock, FiShare2, FiX} from 'react-icons/fi';

const date = value => new Date(value).toLocaleDateString('ko-KR', {month: 'long', day: 'numeric'});

const shortDate = value => { const d = new Date(value); return (d.getMonth() + 1) + '/' + d.getDate(); };

// "근거" link: opens a small preview with the original quote; without a quote it goes straight to the session.
function Evidence({item, onSource, end = false}) {
 const [open, setOpen] = useState(false);
 const root = useRef(null);
 const trigger = useRef(null);
 const close = useRef(null);
 const quote = item.quote || item.source?.ref?.quote;
 useEffect(() => {
  if (!open) return;
  close.current?.focus();
  const outside = event => { if (!root.current?.contains(event.target)) setOpen(false); };
  const escape = event => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); } };
  document.addEventListener('pointerdown', outside);
  document.addEventListener('keydown', escape);
  return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
 }, [open]);
 if (!quote) return <button type="button" className="evidence-link" onClick={() => onSource(item.source)}>근거 <FiChevronRight aria-hidden="true"/></button>;
 return <span className="evidence" ref={root}>
  <button type="button" ref={trigger} className="evidence-link" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)}>근거 <FiChevronRight aria-hidden="true"/></button>
  {open && <div className={'evidence-pop' + (end ? ' end' : '')} role="dialog" aria-label="근거 미리보기">
   <div className="evidence-head"><strong>근거</strong>
    <button type="button" ref={close} className="evidence-close" aria-label="닫기" onClick={() => { setOpen(false); trigger.current?.focus(); }}><FiX aria-hidden="true"/></button></div>
   <blockquote>{quote}</blockquote>
   {item.topic && <p className="evidence-from">주제 · {item.topic}</p>}
   <button type="button" className="evidence-open" onClick={() => onSource(item.source)}>세션에서 보기 <FiArrowRight aria-hidden="true"/></button>
  </div>}
 </span>;
}

function Meta({children}) { return <div className="memory-meta">{children}</div>; }

export default function ProjectMemory({projectId, objective, onSource, onStart, busy, startBlocked}) {
 const [memory, setMemory] = useState(null);
 const [error, setError] = useState('');
 const [revision, reload] = useState(0);
 const [map, setMap] = useState(null);
 const [mapOpen,setMapOpen]=useState(false);
 const [relatedOpen,setRelatedOpen]=useState(false);
 const mapDialog=useRef(null);
 const mapTrigger=useRef(null);
 useEffect(()=>{
  if(!mapOpen)return;
  const dialog=mapDialog.current;
  if(!dialog.open)dialog.showModal();
  return ()=>{if(dialog.open)dialog.close()};
 },[mapOpen]);
 function closeMap(restoreFocus=true){
  mapDialog.current?.close();
  setMapOpen(false);
  if(restoreFocus)mapTrigger.current?.focus();
 }
 const [mapError, setMapError] = useState('');
 const [mapRevision, reloadMap] = useState(0);
 const refreshMap=()=>reloadMap(value=>value+1);

 useEffect(()=>{
  const controller=new AbortController();
  setMapError('');
  fetch('/api/projects/'+projectId+'/decision-map',{signal:controller.signal,cache:'no-store'})
   .then(async response=>{
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'의사결정 지도를 불러오지 못했어요.');
    if(!controller.signal.aborted)setMap(data);
   }).catch(error=>{if(!controller.signal.aborted)setMapError(error.message)});
  return ()=>controller.abort();
 },[projectId,mapRevision]);

 useEffect(() => {
  const controller = new AbortController();
  setError('');
  fetch('/api/projects/'+projectId+'/memory', {signal: controller.signal, cache: 'no-store'})
   .then(async response => {
    const data = await response.json();
    if (!response.ok) throw Error(data.error || '프로젝트 메모리를 불러오지 못했어요.');
    if (!controller.signal.aborted) setMemory(data);
   })
   .catch(error => {
    if (!controller.signal.aborted) setError(error.message);
   });
  return () => controller.abort();
 }, [projectId, revision]);

 async function start(question) {
  const result = await onStart(question.source);
  if (result === 'continuation_unavailable') {
   setMemory(null);
   reload(value => value + 1);
   refreshMap();
  }
 }

 const {latest, history = [], decisions = [], related = []} = memory || {};
 const question=latest?.question;
 const questionResolved=question&&map?.groups?.some(group=>group.nodes.some(node=>
  node.state==='resolved'&&node.source.runId===question.source.runId&&node.source.objectId===question.source.objectId));
 const questionInMap=question&&map?.openQuestions?.find(node=>
  node.source.runId===question.source.runId&&node.source.objectId===question.source.objectId);
 const directions=map?.current?.length?map.current:[...decisions.slice(0,1)];
 const shownIds=new Set(directions.map(item=>item.source.objectId));
 const earlier=decisions.filter(item=>!shownIds.has(item.source.objectId));
 const trail=history.slice(-3);
 return <section className="panel project-memory" aria-labelledby="memory-title">
  <header className="memory-heading">
   <FiBookOpen aria-hidden="true"/>
   <div><h2 id="memory-title">프로젝트 메모리</h2></div>
   <button ref={mapTrigger} type="button" className="button secondary memory-map-trigger" aria-haspopup="dialog"
    onClick={()=>setMapOpen(true)}><FiShare2 aria-hidden="true"/> 의사결정 지도 보기</button>
  </header>
  {mapOpen&&<dialog ref={mapDialog} className="decision-map-dialog" aria-labelledby="decision-map-title"
   onCancel={event=>{event.preventDefault();closeMap()}} onClick={event=>{if(event.target===event.currentTarget)closeMap()}}>
   <header className="decision-dialog-header"><div><h2 id="decision-map-title">의사결정 지도</h2>
    <p>프로젝트 시작부터 현재까지{map?.available?' · '+map.sessionCount+'개 세션':''}</p></div>
    <button type="button" className="icon-button decision-dialog-close" aria-label="의사결정 지도 닫기" onClick={()=>closeMap()}><FiX aria-hidden="true"/></button>
   </header>
   <div className="decision-dialog-content">
    {mapError?<p role="alert" className="analysis-error">{mapError} <button type="button" className="text-button" onClick={refreshMap}>다시 불러오기</button></p>
     :!map?<p role="status">의사결정 지도를 불러오고 있어요…</p>
     :!map.available?<p>지도를 열려면 의사결정 지도 DB를 먼저 적용해 주세요.</p>
     :<ProjectDecisionMap projectId={projectId} objective={objective} map={map} onRefresh={refreshMap}
      onSource={source=>{closeMap(false);onSource(source)}} onStart={item=>{closeMap();start(item)}} busy={busy} startBlocked={startBlocked}/>}
   </div>
  </dialog>}
  {error ? <div className="analysis-error" role="alert">{error} <button className="text-button" onClick={() => reload(value => value + 1)}>다시 불러오기</button></div>
   : !memory ? <p className="empty" role="status">프로젝트 메모리를 불러오고 있어요…</p>
   : !latest ? <div className="empty"><h3>아직 완료된 분석이 없어요</h3><p>새 작업을 시작하거나, 목록에서 종료된 세션을 열고 분석해 보세요.</p></div>
   : <>
    <section className="memory-next" aria-label="이어서 할 일">
     <div>
      <p className="memory-kicker">{map?.current?.length?'지금 방향':'최근 결정'}</p>
      {directions.length ? directions.map(item=><div key={item.source.objectId} className="memory-direction-item">
       <p className="memory-lead">{item.text}</p>
       <Meta><span>{date(item.startedAt)} 결정</span><span aria-hidden="true">·</span><Evidence item={item} onSource={onSource}/></Meta>
      </div>) : <p>완료된 작업에서 확인된 결정이 없어요.</p>}
      {trail.length>1&&<ol className="memory-trail" aria-label="여기까지 온 과정">{trail.map((entry,index)=>{
       const last=index===trail.length-1;
       return <li key={entry.sessionId}>
        <span className={'trail-step'+(last?' now':' old')}><time dateTime={entry.startedAt}>{shortDate(entry.startedAt)}</time><span>{entry.judgment.text}</span></span>
        {!last&&<FiArrowRight className="trail-arrow" aria-hidden="true"/>}
       </li>;})}</ol>}
     </div>
     <hr/>
     <div>
      <p className="memory-kicker">다음 질문</p>
      {questionResolved?<p>이 질문은 의사결정 지도에서 해결됨으로 표시됐어요.</p>:latest.question ? <>
       <p className="memory-question-text">{latest.question.text}</p>
       <Meta><Evidence item={latest.question} onSource={onSource}/></Meta>
       {related.length>0&&<>
        <button type="button" className="memory-fold" aria-expanded={relatedOpen} aria-controls="memory-related" onClick={()=>setRelatedOpen(value=>!value)}>
         관련된 지난 기록 {related.length}건 <FiChevronDown aria-hidden="true"/></button>
        {relatedOpen&&<ul className="memory-related-list" id="memory-related">{related.map(({item, startedAt, matches})=><li key={item.source.objectId}>
         <p>{item.text}</p>
         <Meta><time dateTime={startedAt}>{date(startedAt)}</time><span aria-hidden="true">·</span><span>공통 주제: {matches.join(', ')}</span><span aria-hidden="true">·</span><Evidence item={item} onSource={onSource}/></Meta>
        </li>)}</ul>}
       </>}
      </> : <p>{latest.summaryStatus === 'complete' ? '이 작업에서 확인된 남은 질문이 없어요.'
       : latest.summaryStatus === 'failed' ? '회고를 만들지 못했어요. 세션에서 회고를 다시 시도해 보세요.'
       : ['queued', 'processing'].includes(latest.summaryStatus) ? '회고를 정리하고 있어요. 세션에서 진행 상황을 확인하세요.'
       : '세션에서 회고를 만들면 남은 질문을 확인할 수 있어요.'}</p>}
      {!latest.question && <button className="text-button" onClick={() => onSource({sessionId: latest.sessionId})}>작업 세션 열기 <FiArrowRight aria-hidden="true"/></button>}
     </div>
     {latest.question&&!questionResolved&&<div className="memory-cta">
      <button className="button memory-start" disabled={busy || !!startBlocked} onClick={() => start(questionInMap||latest.question)}>이 질문으로 새 작업 시작 <FiArrowRight aria-hidden="true"/></button>
      {startBlocked && <p className="activity-muted">{startBlocked}</p>}
     </div>}
    </section>
    {map?.available&&new Set(map.groups.flatMap(group=>group.nodes.map(node=>node.source.sessionId))).size>1&&
     <ProjectDecisionSuggestions projectId={projectId} onSource={onSource} onApproved={refreshMap}/>}
    {earlier.length>0&&<section className="memory-earlier" aria-labelledby="memory-earlier-title">
     <h3 id="memory-earlier-title">이전 결정</h3>
     <ul>{earlier.map(item=><li key={item.source.objectId}>
      <time dateTime={item.startedAt}>{date(item.startedAt)}</time>
      <span>{item.text}</span>
      <Evidence item={item} onSource={onSource} end/>
     </li>)}</ul>
    </section>}
    {history.length > 1 && <details className="memory-history">
     <summary><FiClock aria-hidden="true"/> 판단의 흐름 <FiChevronDown className="history-chevron" aria-hidden="true"/></summary>
     <ol>{history.map(entry => <li key={entry.sessionId}>
      <time dateTime={entry.startedAt}>{date(entry.startedAt)}</time>
      <h4>{entry.judgment.type === 'hypothesis' ? '고려한 방향' : '내 결정'}</h4>
      <p>{entry.judgment.text}</p>
      {entry.judgment.quote&&<figure className="memory-quote"><figcaption>당시 판단의 근거</figcaption><blockquote>{entry.judgment.quote}</blockquote></figure>}
     </li>)}</ol>
    </details>}
   </>}
 </section>;
}
