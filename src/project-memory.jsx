'use client';

import {useEffect, useId, useRef, useState} from 'react';
import ProjectDecisionMap from './project-decision-map';
import ProjectDecisionSuggestions from './project-decision-suggestions';
import {FiArrowRight, FiBookOpen, FiCheckCircle, FiChevronDown, FiChevronRight, FiClock, FiLink, FiShare2, FiX} from 'react-icons/fi';

const showDecisionMap = false;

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

function FlowJudgment({entry, onSource, featured = false}) {
 const [open, setOpen] = useState(false);
 const evidenceId = useId();
 const {judgment, startedAt} = entry;
 const quote = judgment.quote || judgment.source?.ref?.quote;
 const kind = judgment.type === 'hypothesis' ? '고려한 방향' : '내 결정';
 const metadata = <p className="memory-flow-meta"><time dateTime={startedAt}>{date(startedAt)}</time> · {kind}</p>;

 return <>
  {featured && <p className="memory-flow-kicker">최근 판단</p>}
  <div className="memory-flow-row">
   <div className="memory-flow-copy">
    {!featured && metadata}
    <h4 className="memory-flow-title">{judgment.text}</h4>
    {featured && metadata}
   </div>
   {quote ? <button type="button" className="memory-flow-toggle" aria-expanded={open} aria-controls={evidenceId}
    onClick={() => setOpen(value => !value)}>{open ? '근거 접기' : '근거 보기'} <FiChevronDown aria-hidden="true"/></button>
    : judgment.source?.sessionId && <button type="button" className="memory-flow-toggle"
     onClick={() => onSource(judgment.source)}>세션 보기 <FiArrowRight aria-hidden="true"/></button>}
  </div>
  {quote && <div id={evidenceId} className="memory-flow-evidence" hidden={!open}>
   <blockquote>{quote}</blockquote>
   {judgment.source?.sessionId && <button type="button" className="evidence-open" onClick={() => onSource(judgment.source)}>
    세션에서 원문 보기 <FiArrowRight aria-hidden="true"/>
   </button>}
  </div>}
 </>;
}

export default function ProjectMemory({projectId, objective, onSource, onStart, busy, startBlocked}) {
 const [memory, setMemory] = useState(null);
 const [error, setError] = useState('');
 const [revision, reload] = useState(0);
 const [map, setMap] = useState(null);
 const [mapOpen,setMapOpen]=useState(false);
 const [view,setView]=useState(null);
 const cardRefs=useRef({}),backRef=useRef(null),lastView=useRef(null);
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
 const available={decisions:earlier.length>0,flow:history.length>1,related:related.length>0};
 const activeView=view&&available[view]?view:null;
 useEffect(()=>{
  if(activeView)backRef.current?.focus();
  else if(lastView.current)cardRefs.current[lastView.current]?.focus();
 },[activeView]);
 const openView=name=>{lastView.current=name;setView(name)};
 const recentJudgment=history.at(-1);
 const previous=history.at(-2)?.judgment;
 const cards=[
  available.decisions&&{key:'decisions',title:'이전 결정',Icon:FiCheckCircle,text:earlier[0].text,
   meta:'결정 '+earlier.length+'개 · 마지막 '+shortDate(earlier[0].startedAt)},
  available.flow&&{key:'flow',title:'판단의 흐름',Icon:FiClock,label:previous.type==='hypothesis'?'고려했던 방향':'이전 판단',text:previous.text,
   meta:history.length+'단계 · '+shortDate(history[0].startedAt)+' → '+shortDate(recentJudgment.startedAt)},
  available.related&&{key:'related',title:'관련된 지난 기록',Icon:FiLink,text:related[0].item.text,
   meta:related.length+'건'+(related[0].matches?.[0]?' · 공통 주제 '+related[0].matches[0]:'')}
 ].filter(Boolean);
 const details={
  decisions:{title:'이전 결정',sub:'지금 방향에 나온 결정은 빼고 보여줘요.'},
  flow:{title:'판단의 흐름'},
  related:{title:'관련된 지난 기록',sub:'다음 질문과 겹치는 주제의 지난 기록이에요.'}
 };
 return <section className="panel project-memory" aria-label="프로젝트 메모리">
  {!activeView&&<header className="memory-heading">
   <FiBookOpen aria-hidden="true"/>
   <div><h2>프로젝트 메모리</h2></div>
   {showDecisionMap&&<button ref={mapTrigger} type="button" className="button secondary memory-map-trigger" aria-haspopup="dialog"
    onClick={()=>setMapOpen(true)}><FiShare2 aria-hidden="true"/> 의사결정 지도 보기</button>}
  </header>}
  {showDecisionMap&&mapOpen&&<dialog ref={mapDialog} className="decision-map-dialog" aria-labelledby="decision-map-title"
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
   : activeView ? <div className={activeView==='flow' ? 'memory-detail memory-flow-detail' : 'memory-detail'}>
    <nav className="memory-crumb" aria-label="현재 위치">
     <button type="button" ref={backRef} onClick={()=>setView(null)}>프로젝트 메모리</button>
     <FiChevronRight aria-hidden="true"/><span aria-current="page">{details[activeView].title}</span>
    </nav>
    <h3>{details[activeView].title}</h3>
    {details[activeView].sub&&<p className="memory-detail-sub">{details[activeView].sub}</p>}
    {activeView==='decisions'&&<ul className="memory-rows">{earlier.map(item=><li key={item.source.objectId}>
     <time dateTime={item.startedAt}>{date(item.startedAt)}</time>
     <span>{item.text}</span>
     <Evidence item={item} onSource={onSource} end/>
    </li>)}</ul>}
    {activeView==='flow'&&<>
     <div className="memory-flow-featured">
      <FlowJudgment key={recentJudgment.sessionId} entry={recentJudgment} onSource={onSource} featured/>
     </div>
     <ol className="memory-flow" role="list" aria-label="이전 판단">
      {history.slice(0,-1).map(entry=><li key={entry.sessionId}>
       <FlowJudgment entry={entry} onSource={onSource}/>
      </li>)}
     </ol>
    </>}
    {activeView==='related'&&<ul className="memory-related-list">{related.map(({item, startedAt, matches})=><li key={item.source.objectId}>
     <p>{item.text}</p>
     <Meta><time dateTime={startedAt}>{date(startedAt)}</time><span aria-hidden="true">·</span><span>공통 주제: {matches.join(', ')}</span><span aria-hidden="true">·</span><Evidence item={item} onSource={onSource}/></Meta>
    </li>)}</ul>}
   </div>
   : <>
    <section className="memory-next" aria-label="이어서 할 일">
     <div>
      <p className="memory-kicker">{map?.current?.length?'지금 방향':'최근 결정'}</p>
      {directions.length ? directions.map(item=><div key={item.source.objectId} className="memory-direction-item">
       <p className="memory-lead">{item.text}</p>
       <Meta><span>{date(item.startedAt)} 결정</span><span aria-hidden="true">·</span><Evidence item={item} onSource={onSource}/></Meta>
      </div>) : <p>완료된 작업에서 확인된 결정이 없어요.</p>}
     </div>
     <hr/>
     <div>
      <p className="memory-kicker">다음 질문</p>
      {questionResolved?<p>{showDecisionMap?'이 질문은 의사결정 지도에서 해결됨으로 표시됐어요.':'이 질문은 해결됐어요.'}</p>:latest.question ? <>
       <p className="memory-question-text">{latest.question.text}</p>
       <Meta><Evidence item={latest.question} onSource={onSource}/></Meta>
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
    {cards.length>0&&<div className="memory-cards">{cards.map(({key,title,Icon,label,text,meta})=>
     <button key={key} type="button" className="memory-summary-card" ref={node=>{cardRefs.current[key]=node}} onClick={()=>openView(key)}>
      <span className="summary-card-top"><span className="summary-card-icon" aria-hidden="true"><Icon size={16}/></span><b>{title}</b><FiChevronRight className="summary-card-go" aria-hidden="true"/></span>
      <span className="summary-card-text">{label&&<small>{label}</small>}{text}</span>
      <span className="summary-card-meta">{meta}</span>
     </button>)}</div>}
   </>}
 </section>;
}
