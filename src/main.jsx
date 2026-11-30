'use client';
import {useEffect,useRef,useState} from 'react';
import SessionDetail from './session-detail';
import ProjectMemory from './project-memory';
import {activityLabels,eventTitle} from '../lib/activity-view';
import {recordingLabels,syncLabels} from '../lib/analysis-view';
import {FiSidebar,FiChevronDown,FiEdit3,FiFolder,FiGlobe,FiHome,FiMessageCircle,FiSearch} from 'react-icons/fi';

async function api(path,method='GET',body){
 const response=await fetch('/api/'+path,{method,headers:{'Content-Type':'application/json'},...(method==='GET'?{}:{body:JSON.stringify(body||{})}),cache:'no-store'});
 const result=await response.json();if(!response.ok)throw Object.assign(Error(result.error||'요청을 처리하지 못했습니다.'),{code:result.code});return result;
}
function extension(action,payload={}){
 return new Promise((resolve,reject)=>{
  const id=crypto.randomUUID(),timer=setTimeout(()=>{window.removeEventListener('message',receive);reject(Error('확장 프로그램을 찾을 수 없습니다. 설치 후 페이지를 새로고침하세요.'))},2500);
  function receive(e){if(e.source!==window||e.origin!==location.origin||e.data?.channel!=='prm-extension'||e.data.id!==id)return;clearTimeout(timer);window.removeEventListener('message',receive);const response=e.data.response;if(e.data.error||response?.error)reject(Error(e.data.error||response.error));else resolve(response)}
  window.addEventListener('message',receive);window.postMessage({channel:'prm-web',id,action,payload},location.origin);
 });
}
const format=value=>new Date(value).toLocaleString('ko-KR');
function ago(value){const m=Math.floor((Date.now()-new Date(value))/60000);if(m<1)return '방금 전';if(m<60)return m+'분 전';if(m<1440)return Math.floor(m/60)+'시간 전';if(m<10080)return Math.floor(m/1440)+'일 전';return new Date(value).toLocaleDateString('ko-KR')}
export default function App(){
 const [projects,setProjects]=useState([]),[chosen,setChosen]=useState(null),[sessionId,setSessionId]=useState(null),[events,setEvents]=useState([]),[status,setStatus]=useState(null),[modal,setModal]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),[name,setName]=useState(''),[objective,setObjective]=useState('');
 const [projectsExpanded,setProjectsExpanded]=useState(true);
 const [sideCollapsed,setSideCollapsed]=useState(false),swipeStart=useRef(null),toggleRef=useRef(null);
 useEffect(()=>{try{setSideCollapsed(localStorage.getItem('prm.sideCollapsed')==='1')}catch{}},[]);
 function setSide(next){setSideCollapsed(next);try{localStorage.setItem('prm.sideCollapsed',next?'1':'0')}catch{}}
 function swipeBegin(event){const t=event.touches[0];swipeStart.current=event.target.closest?.('.detail-layout>div:first-child')?{x:t.clientX,y:t.clientY}:null}
 function swipeEnd(event){const s=swipeStart.current;swipeStart.current=null;if(!s||!window.matchMedia('(min-width: 901px)').matches)return;const t=event.changedTouches[0],dx=t.clientX-s.x,dy=t.clientY-s.y;if(Math.abs(dx)<60||Math.abs(dx)<Math.abs(dy)*1.5)return;setSide(dx<0)}
 const [eventsLoading,setEventsLoading]=useState(false),[eventsError,setEventsError]=useState('');
 const [today,setToday]=useState('');
 useEffect(()=>{setToday(new Date().toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'long'}))},[]);
 const eventRequest=useRef(0), navigation=useRef(0);
 const [memorySource,setMemorySource]=useState(null);
 const [savingSession,setSavingSession]=useState(null),[justSaved,setJustSaved]=useState(null);
 function selectProject(id){navigation.current++;setMemorySource(null);eventRequest.current++;setChosen(id);setSessionId(null);setEvents([]);setEventsLoading(false);setEventsError('')}
 async function refresh(){try{setProjects(await api('projects'));setError('')}catch(e){setError(e.message)}try{setStatus(await extension('status'))}catch{setStatus(null)}}
 useEffect(()=>{refresh()},[]);
 async function loadEvents(id){const request=++eventRequest.current;setSessionId(id);setEvents([]);setEventsLoading(true);setEventsError('');try{const next=await api('sessions/'+id+'/events');if(request===eventRequest.current){setEvents(next);setEventsLoading(false)}}catch(e){if(request===eventRequest.current){setEventsError(e.message);setEventsLoading(false)}}}
 const project=projects.find(p=>p.id===chosen),sessions=project?.sessions||[],current=sessions.find(s=>s.recording_status!=='closed'),selected=sessions.find(s=>s.id===sessionId);
 const allSessions=projects.flatMap(p=>(p.sessions||[]).map(s=>({...s,project:p}))),latest=allSessions.find(s=>s.recording_status!=='closed')||[...allSessions].sort((a,b)=>b.started_at.localeCompare(a.started_at))[0],live=allSessions.find(s=>s.recording_status!=='closed');
 const liveId=live?.id;
 useEffect(()=>{
  if(busy)return;
  let cancelled=false,timer;
  async function update(){
   const request=eventRequest.current;
   let connection;
   try{connection=await extension('status')}catch{connection=null}
   if(cancelled)return;
   setStatus(connection);
   if(liveId&&connection?.session?.id===liveId&&!connection.closing&&connection.pending){
    try{await extension('sync')}catch{} // The extension also retries its own queue.
   }
   if(!cancelled&&liveId===sessionId&&liveId&&request===eventRequest.current){
    try{
     const next=await api('sessions/'+liveId+'/events');
     if(!cancelled&&request===eventRequest.current){
      setEvents(previous=>previous.length>next.length?previous:next);
      setEventsError('');
     }
    }catch{} // Keep the last good view during a transient polling failure.
   }
   if(!cancelled)timer=setTimeout(update,liveId?2000:10000);
  }
  timer=setTimeout(update,liveId?1000:10000);
  return()=>{cancelled=true;clearTimeout(timer)};
 },[liveId,sessionId,busy]);
 const [now,setNow]=useState(Date.now());
 useEffect(()=>{if(!live)return;setNow(Date.now());const id=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(id)},[live?.id]);
 const clock=start=>{const t=Math.max(0,Math.floor((now-new Date(start))/1000));return [Math.floor(t/3600),Math.floor(t/60)%60,t%60].map(n=>String(n).padStart(2,'0')).join(':')};
 function openSession(s){
  selectProject(s.project.id);
  if(s.recording_status!=='closed')loadEvents(s.id);
 }
 function openMemorySource(source){
  if(!sessions.some(session=>session.id===source.sessionId))return;
  navigation.current++;
  setMemorySource(source.evidenceId||source.ref?source:null);
  loadEvents(source.sessionId);
 }
 function openListedSession(id){
  navigation.current++;
  setMemorySource(null);
  return loadEvents(id);
 }
 async function run(fn){setBusy(true);setError('');try{return await fn()}catch(e){setError(e.message);return e.code}finally{setBusy(false)}}
 async function create(e){e.preventDefault();await run(async()=>{const p=await api('projects','POST',{title:name,objective});setChosen(p.id);setName('');setObjective('');setModal(false);await refresh()})}
 async function start(source){
  const navigationAtStart=navigation.current;
  return run(async()=>{
   const connection=await extension('status');
   if(connection.session||live)throw Error('이미 진행 중인 작업 세션이 있습니다.');
   const continuation=source&&{sessionId:source.sessionId,runId:source.runId,objectId:source.objectId,...(source.trailId?{trailId:source.trailId}:{})};
   const session=await api('projects/'+project.id+'/sessions','POST',{device_id:connection.deviceId,...(continuation?{continuation}:{})});
   try{await extension('start',{session})}
   catch(error){
    await refresh();
    if(navigationAtStart===navigation.current)openListedSession(session.id);
    throw Error('세션은 만들어졌어요. 확장 프로그램을 다시 연결해 주세요. '+error.message);
   }
   await refresh();
   if(navigationAtStart===navigation.current)await openListedSession(session.id);
  });
 }
 async function reconnect(){await run(async()=>{if(!current||!status||status.session)throw Error('연결 상태를 확인하세요.');if(status.deviceId!==current.device_id)throw Error('세션을 시작한 확장 프로그램과 장치가 다릅니다.');if(current.recording_status!=='recording')throw Error('종료 중인 세션의 원래 대기열이 필요합니다.');await extension('start',{session:current});await refresh()})}
 async function stop(){
  const id=current?.id,navigationAtStop=navigation.current;
  if(!id)return;
  setSavingSession(id);
  try{
   await run(async()=>{
    try{await extension('stop')}
    catch(error){await refresh();throw error}
    await refresh();
    setJustSaved(id);
    if(navigationAtStop===navigation.current)await openListedSession(id);
   });
  }finally{setSavingSession(null)}
 }
 async function setAutoAnalysis(id,enabled){
  await run(async()=>{
   const saved=await api('projects/'+id+'/auto-analysis','POST',{enabled});
   setProjects(items=>items.map(item=>item.id===id?{...item,auto_analysis_enabled:saved.auto_analysis_enabled}:item));
  });
 }
 async function remove(kind,id){if(!confirm('선택한 기록과 관련 이벤트를 삭제할까요?'))return;await run(async()=>{await api(kind+'/'+id,'DELETE');if(kind==='projects'){setChosen(null);setSessionId(null)}else {setSessionId(null);setEvents([])}await refresh()})}
 const connectedSession=status?.session?.id===current?.id && !!current;
 const pending=connectedSession?(status.pending??0):0;
 const recorded=connectedSession&&Number.isFinite(status.recorded)?status.recorded:null;
 const recentEvents=selected?.id&&selected.id===current?.id?[...events].slice(-3).reverse():[];
 const elapsed=current?clock(current.started_at):'';
 const card=!status?{tone:'warn',title:'확장 프로그램을 연결해주세요',meta:'연결되지 않음 · 설치 후 다시 확인하세요',action:'연결 다시 확인',onClick:()=>run(refresh)}
  :!current?{tone:'ok',title:'새로운 흐름을 시작해볼까요?',meta:'확장 프로그램 연결됨',action:'작업 시작하기',onClick:()=>start()}
  :connectedSession?{tone:'live',badge:savingSession||status.closing?'저장 중':status.paused?'일시 중지':'기록 중',title:elapsed,
   meta:savingSession?'남은 활동을 저장하고 있어요.':`수집 ${recorded??events.length}건${pending?` · 전송 대기 ${pending}건`:''}`,
   action:savingSession?'저장 중…':status.closing?'저장 다시 시도':'작업 종료하기',onClick:stop}
  :{tone:'warn',title:'기록이 멈췄어요',meta:'확장 프로그램과 다시 연결해야 합니다',action:'다시 연결하기',onClick:reconnect};
 const sideToggle=<button type="button" className="side-toggle" aria-expanded={!sideCollapsed} aria-controls="session-side" title={sideCollapsed?'세션 목록 펼치기':'세션 목록 접기'} aria-label={sideCollapsed?'세션 목록 펼치기':'세션 목록 접기'} ref={toggleRef} onClick={()=>{setSide(!sideCollapsed);requestAnimationFrame(()=>toggleRef.current?.focus())}}><FiSidebar size={18} aria-hidden="true"/></button>;
 const sideRail=<div className="side-rail">{sideToggle}{card.tone==='live'&&<span className="rail-live" role="img" aria-label="기록 중" title="기록 중"><i aria-hidden="true"/></span>}</div>;
 return <><header className="topbar"><button type="button" className="brand" title="홈으로 이동" onClick={()=>selectProject(null)}><span className="brand-mark" aria-hidden="true">✳</span>Personal Reasoning Memory</button><div className="top-right"><span className="avatar">P</span></div></header><div className={project?"shell project-shell":"shell"}><aside className="sidebar"><div className="sidebar-profile"><span className="sidebar-avatar" aria-hidden="true">u</span><strong>user</strong></div><button className={"side-button sidebar-home "+(!project?"active":"")} aria-current={!project?'page':undefined} onClick={()=>selectProject(null)}><FiHome size={18} aria-hidden="true"/><span>홈</span></button><button className="sidebar-group" aria-expanded={projectsExpanded} aria-controls="sidebar-project-list" onClick={()=>setProjectsExpanded(value=>!value)}><FiChevronDown className={projectsExpanded?"group-chevron":"group-chevron collapsed"} size={16} aria-hidden="true"/><FiFolder size={20} aria-hidden="true"/><span>프로젝트</span></button><nav id="sidebar-project-list" className="sidebar-projects" aria-label="프로젝트 바로가기" hidden={!projectsExpanded}>{projects.length?<ul>{projects.map(p=><li className="sidebar-project-branch" key={p.id}><button className={"side-button sidebar-project "+(chosen===p.id?"active":"")} title={p.title} aria-current={chosen===p.id?'page':undefined} onClick={()=>selectProject(p.id)}><span className="sidebar-project-title">{p.title}</span></button></li>)}</ul>:<p className="sidebar-empty">아직 프로젝트가 없습니다.</p>}</nav></aside><main className={project?"main project-main":"main"}>
 {error&&<div className="notice" role="alert"><strong>확인 필요</strong> {error}</div>}
 {!project?<><div className="eyebrow home-eyebrow">{today?today+' · user님의 작업 공간':'작업 공간'}</div><div className="heading-row"><div><h1 className="home-title"><mark>무엇을</mark> 찾아봤고,<br/><mark>왜</mark> 그렇게 생각했는지.</h1><ul className="source-chips" aria-label="수집하는 활동"><li><FiGlobe aria-hidden="true"/>방문한 페이지</li><li><FiSearch aria-hidden="true"/>검색어</li><li><FiMessageCircle aria-hidden="true"/>ChatGPT 대화</li><li><FiEdit3 aria-hidden="true"/>메모</li></ul><p className="sub home-sub">프로젝트별로 모아 생각의 흐름을 다시 확인하세요.</p></div>{projects.length>0&&<button className="button" onClick={()=>setModal(true)}>＋ 새 프로젝트</button>}</div>{!projects.length?<div className="welcome"><div className="welcome-copy"><h2>첫 프로젝트부터 시작해볼까요?</h2><p>프로젝트를 만들고 작업 세션을 시작하면 탐색한 흔적이 자동으로 모입니다.</p><button className="button light" onClick={()=>setModal(true)}>첫 프로젝트 만들기</button></div><ol className="welcome-steps"><li><strong>프로젝트 만들기</strong><span>알아보려는 주제와 목표를 정해요</span></li><li><strong>작업 세션 시작</strong><span>Chrome에서 평소처럼 탐색해요</span></li><li><strong>흐름 다시 보기</strong><span>찾아본 것과 대화를 시간순으로 확인해요</span></li></ol></div>:<><div className="overview"><div className="continue">{latest?<><div className="continue-top"><div className="eyebrow">CONTINUE</div>{latest.recording_status!=='closed'&&<span className="badge recording">기록 중</span>}</div><h2>{latest.project.title}</h2><p>{latest.recording_status!=='closed'?<span className="session-timer">{clock(latest.started_at)}</span>:<>마지막 작업 · {ago(latest.started_at)}</>} · 활동 {latest.event_count??0}건</p><button className="button" onClick={()=>openSession(latest)}>{latest.recording_status!=='closed'?'세션 보기 →':'이어서 작업하기 →'}</button></>:<><div className="eyebrow">CONTINUE</div><h2>아직 기록된 세션이 없어요</h2><p>프로젝트에서 작업 세션을 시작해보세요.</p><button className="button" onClick={()=>selectProject(projects[0].id)}>{projects[0].title} 열기 →</button></>}</div><div className="summary"><div className="eyebrow">YOUR ACTIVITY</div><div className="stats"><div className="stat-row"><span className="stat-number">{projects.length}</span><span className="stat-label">프로젝트</span></div><div className="stat-row"><span className="stat-number">{allSessions.length}</span><span className="stat-label">세션</span></div></div></div></div><div className="section-head"><div><h2>내 프로젝트</h2><p>생각을 이어갈 프로젝트를 선택하세요.</p></div></div><div className="grid">{projects.map(p=><button className="project-card" key={p.id} onClick={()=>selectProject(p.id)}><div className="card-top"><span className="project-icon">◈</span><span className="arrow">↗</span></div><h3>{p.title}</h3><p>{p.objective||'프로젝트 목표를 설정하지 않았습니다.'}</p><div className="card-footer">세션 {p.sessions?.length||0}개 · 생성 {format(p.created_at)}</div></button>)}<button className="project-card create-card" onClick={()=>setModal(true)}><span className="plus">＋</span><strong>새 프로젝트 만들기</strong></button></div></>}</>:<><header className="project-title"><h1>{project.title}</h1><p title={project.objective||undefined}>{project.objective||'프로젝트 목표를 설정하지 않았습니다.'}</p></header><div className={"detail-layout"+(sideCollapsed?" side-collapsed":"")} onTouchStart={swipeBegin} onTouchEnd={swipeEnd}><div className="project-column" tabIndex={0} role="region" aria-label="작업 세션 및 세션 목록">{sideCollapsed&&sideRail}<section id="session-side" className="panel session-card"><div className="panel-head"><div className="eyebrow" title="Chrome에서 수집된 활동을 기록합니다.">작업 세션</div><div className="panel-head-actions">{card.badge&&<span className="badge recording">{card.badge}</span>}{!sideCollapsed&&sideToggle}</div></div><div className="session-focus"><h3 className={card.tone==='live'?'session-timer':undefined}>{card.title}</h3><div className={'extension-status '+card.tone} role="status"><span className="connection-dot" aria-hidden="true"/>{card.meta}</div>{status?.error&&<div className="extension-error" role="alert">{status.error}</div>}<button className="button" disabled={busy||!!savingSession} onClick={card.onClick}>{card.action}</button>{typeof project.auto_analysis_enabled==='boolean'&&<div className="auto-analysis-setting">
  <label><input type="checkbox" checked={project.auto_analysis_enabled} disabled={busy}
   aria-describedby="auto-analysis-description" onChange={event=>setAutoAnalysis(project.id,event.target.checked)}/> 작업 종료 후 자동 분석</label>
  <p id="auto-analysis-description">활동이 저장되면 AI 분석을 시작해요. OpenAI API 사용량이 발생합니다.</p>
 </div>}{recentEvents.length>0&&<div className="live-recent">
  <strong>최근 저장된 활동</strong><ul>{recentEvents.map(event=><li key={event.id}><span>{activityLabels[event.event_type]}</span> {eventTitle(event)}</li>)}</ul>
 </div>}</div></section><section className="panel desktop-session-list"><div className="panel-head"><div className="eyebrow" title="저장된 원본 활동을 확인합니다.">세션</div></div><div className="session-list">{sessions.length?[...sessions].sort((a,b)=>b.started_at.localeCompare(a.started_at)).map(s=><div className={"session-item "+(sessionId===s.id?"selected":"")} key={s.id}><div><strong>{format(s.started_at)}</strong><p>{recordingLabels[s.recording_status]||'상태 확인 필요'} · {syncLabels[s.sync_status]||'동기화 확인 필요'} · {s.event_count}건</p></div><button aria-current={sessionId===s.id?"true":undefined} onClick={()=>openListedSession(s.id)}>세션 열기 →</button></div>):<div className="empty">아직 작업 세션이 없습니다.</div>}</div></section><button className="button secondary project-delete" disabled={!!current||busy} onClick={()=>remove('projects',project.id)}>프로젝트 삭제</button></div><div className="project-column session-content-column" role="region" aria-label="세션 상세"><label className="mobile-session-picker">작업 세션<select value={sessionId||''} onChange={event=>{if(event.target.value)openListedSession(event.target.value)}}><option value="" disabled>확인할 세션을 선택하세요</option>{[...sessions].sort((a,b)=>b.started_at.localeCompare(a.started_at)).map(s=><option key={s.id} value={s.id}>{format(s.started_at)} · {recordingLabels[s.recording_status]} · 활동 {s.event_count}건</option>)}</select></label>{selected?<><SessionDetail onBack={()=>selectProject(project.id)} key={selected.id} session={selected} events={events} eventsLoading={eventsLoading} eventsError={eventsError} sourceTarget={memorySource} justSaved={justSaved===selected.id} liveCount={selected.id===current?.id?Math.max(recorded??0,events.length):null} onRetryEvents={()=>loadEvents(selected.id)} onRemove={()=>remove('sessions',selected.id)} onPrevious={openMemorySource} previousAvailable={sessions.some(session=>session.id===selected.continuation?.source?.sessionId)}/></>:<ProjectMemory key={project.id} projectId={project.id} objective={project.objective} onSource={openMemorySource} onStart={start} busy={busy} startBlocked={!status?'Chrome 확장 프로그램을 연결해 주세요.':live||status.session?'진행 중인 작업을 종료한 후 시작할 수 있어요.':''}/>}</div></div></>}
 <p className="footer-note">본인 PC에서만 사용하는 개발용 수집 환경입니다.</p></main></div>
 {modal&&<div className="modal-wrap"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="create-title"><div className="modal-header"><h2 id="create-title">새 프로젝트 만들기</h2><button className="icon-button" onClick={()=>setModal(false)} aria-label="닫기">×</button></div><form onSubmit={create}><label className="field">프로젝트 이름<input required maxLength={100} value={name} onChange={e=>setName(e.target.value)} /></label><label className="field">프로젝트 목표<textarea value={objective} onChange={e=>setObjective(e.target.value)} /></label><div className="modal-actions"><button className="button secondary" type="button" onClick={()=>setModal(false)}>취소</button><button className="button" disabled={busy}>프로젝트 만들기</button></div></form></section></div>}</>;
}
