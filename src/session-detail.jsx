'use client';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import ActivityTimeline from './activity';
import AnalysisPanel,{analysisRequest} from './analysis';
import {recordingLabels,syncLabels,runStatusLabels} from '../lib/analysis-view';

function useSessionAnalysis(session, requestedRun){
 const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(session.recording_status==='closed'),[revision,setRevision]=useState(0);
 useEffect(()=>{
  if(session.recording_status!=='closed'){setLoading(false);return;}
  const controller=new AbortController();let timer;
  async function refresh(){
   try{
    const query=requestedRun?'?run='+encodeURIComponent(requestedRun):'';
    const next=await analysisRequest(`/api/sessions/${session.id}/analysis`+query,'GET',controller.signal);
    if(controller.signal.aborted)return;
    setData(next);setError('');setLoading(false);
    if(next.runs?.some(run=>['queued','processing'].includes(run.status)||['queued','processing'].includes(run.summary?.status)))timer=setTimeout(refresh,3000);
   }catch(e){if(!controller.signal.aborted){setError(e.message);setLoading(false)}}
  }
  refresh();return()=>{controller.abort();clearTimeout(timer)};
 },[session.id,session.recording_status,requestedRun,revision]);
 return {data,error,loading,refresh:()=>setRevision(value=>value+1)};
}
const sessionTabs=[['flow','요약'],['episodes','주제별 생각의 흐름'],['activity','활동 기록']];
export default function SessionDetail({session,events,eventsLoading,eventsError,onRetryEvents,onRemove,onBack,sourceTarget,onPrevious,previousAvailable,justSaved,liveCount}){
 const {data,error,loading,refresh}=useSessionAnalysis(session, sourceTarget?.runId);
 const [tab,setTab]=useState(null),[runId,setRunId]=useState(null),[targetId,setTargetId]=useState(null),[busy,setBusy]=useState(false),[actionError,setActionError]=useState('');
 const alive=useRef(false),tabRefs=useRef([]),root=useRef(null),scrollPositions=useRef({flow:0,episodes:0,activity:0});
 const [jumpId,setJumpId]=useState(null);
 const [visited,setVisited]=useState({flow:false,activity:false});
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
 const runs=data?.runs||[],run=runs.find(item=>item.id===runId)||runs[0];
 useEffect(()=>{if(sourceTarget){setTab('episodes');setRunId(sourceTarget.runId);setTargetId(null)}},[sourceTarget]);
 const autoRun=run?.start_mode==='automatic';
 const selectedTab=tab||(runs.some(item=>item.status==='complete')||autoRun?'flow':'activity');
 function scrollHost(){return window.matchMedia?.('(max-width: 900px)').matches?(document.scrollingElement||document.documentElement):(root.current?.closest('.project-column')||document.documentElement)}
 function changeTab(value){scrollPositions.current[selectedTab]=scrollHost().scrollTop;setTab(value)}
 useLayoutEffect(()=>{scrollHost().scrollTop=scrollPositions.current[selectedTab]},[selectedTab]);
 const panelKey=selectedTab==='activity'?'activity':'flow';
 useEffect(()=>{setVisited(previous=>previous[panelKey]?previous:{...previous,[panelKey]:true})},[panelKey]);
 const pending=runs.some(item=>['queued','processing'].includes(item.status));
 const eligible=session.recording_status==='closed'&&session.sync_status==='synced';
 const noActivity=eligible&&session.event_count===0;
 async function act(kind){
  setBusy(true);setActionError('');
  try{
   const analysisUrl=`/api/sessions/${session.id}/analysis`;
   const url=kind==='summary'?`/api/analysis/${run.id}/summary`:kind==='resume'?analysisUrl+'/resume':analysisUrl;
   const next=await analysisRequest(url,'POST',undefined,kind==='resume'?{runId:run.id}:undefined);
   if(!alive.current)return;
   if(kind!=='summary'){setRunId(next.id);changeTab('flow')}
   refresh();
  }catch(e){if(alive.current)setActionError(e.message)}finally{if(alive.current)setBusy(false)}
 }
 function openActivity(id){setTargetId(id);changeTab('activity')}
 function tabKey(event,index){
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
  event.preventDefault();const last=sessionTabs.length-1,next=event.key==='Home'?0:event.key==='End'?last:Math.min(last,Math.max(0,index+(event.key==='ArrowRight'?1:-1)));changeTab(sessionTabs[next][0]);tabRefs.current[next]?.focus();
 }
 return <section ref={root} className="panel session-detail" aria-labelledby="session-detail-title"><div className="session-sticky"><header className="session-detail-header"><div>{onBack?<nav className="eyebrow session-breadcrumb" aria-label="현재 위치"><ol><li><button type="button" onClick={onBack}>프로젝트 메모리</button></li><li aria-current="page">선택한 작업 세션</li></ol></nav>:<p className="eyebrow">선택한 작업 세션</p>}<h2 id="session-detail-title">{new Date(session.started_at).toLocaleString('ko-KR',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'})}</h2><div className="session-meta"><span>{recordingLabels[session.recording_status]||'상태 확인 필요'}</span><span>{syncLabels[session.sync_status]||'동기화 확인 필요'}</span><span>활동 {liveCount??session.event_count??events.length}건</span></div></div><div className="session-detail-actions">{session.recording_status==='closed'&&<button className="text-button delete-session" onClick={onRemove}>세션 삭제</button>}{eligible&&<button className={run?"button secondary":"button"} disabled={busy||pending||loading||noActivity||!data?.available||!data?.configured} onClick={()=>act('analysis')}>{pending?(run?.status==='queued'?'분석 대기 중':'분석 중'):run?'다시 분석':'분석하기'}</button>}</div></header>
  {(run||session.continuation)&&<div className="session-strip">
   {run&&<div className="strip-status"><span className={'strip-dot '+run.status} aria-hidden="true"/><span role="status">{runStatusLabels[run.status]} · {new Date(run.created_at).toLocaleString('ko-KR',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'})}</span>{runs.length>1&&<details className="analysis-history"><summary>분석 이력</summary><label>확인할 분석<select value={run.id} onChange={event=>{setRunId(event.target.value);setTargetId(null)}}>{runs.map(item=><option value={item.id} key={item.id}>{new Date(item.created_at).toLocaleString('ko-KR')} · {runStatusLabels[item.status]}</option>)}</select></label></details>}</div>}
   {session.continuation&&<aside className="session-continuation strip-continuation">
    <strong>이어서 확인할 질문</strong><span className="strip-question" title={session.continuation.text}>{session.continuation.text}</span>
    {previousAvailable?<button className="text-button" onClick={()=>onPrevious(session.continuation.source)}>이전 기록 보기 →</button>
     :<span className="activity-muted">이전 기록을 열 수 없어요.</span>}
   </aside>}
  </div>}
  {sourceTarget&&data&&!runs.some(item=>item.id===sourceTarget.runId)&&<p className="analysis-note">이전 분석의 근거를 찾을 수 없어요.</p>}
  {justSaved&&eligible&&(autoRun||!run&&!loading&&data)&&<p className="session-saved-note" role="status">
   활동 저장 완료. {autoRun?'자동 분석 · '+runStatusLabels[run.status]
    :noActivity?'기록된 활동이 없어 분석을 시작하지 않았어요.'
    :data.configured&&data.available?'분석하기를 누르면 판단과 근거를 회고로 볼 수 있어요.':'활동 기록에서 방금 저장한 내용을 확인할 수 있어요.'}
  </p>}
  {selectedTab==='activity'&&runs.some(item=>item.status==='complete')&&<button className="text-button saved-view-result" onClick={()=>{
   setRunId(runs.find(item=>item.status==='complete').id);
   changeTab('flow');
  }}>완료된 분석 보기 →</button>}
  {session.recording_status==='closed'&&!eligible&&<p className="analysis-note">활동 전송과 저장이 끝나면 분석할 수 있어요.</p>}
  {data?.available===false&&<p className="analysis-note">분석 기능 설정이 필요합니다.</p>}
  {data?.available&&data.configured===false&&<p className="analysis-note">AI 분석 연결 설정이 필요합니다.</p>}
  {error&&<div className="analysis-error" role="alert">{error} <button className="text-button" onClick={refresh}>다시 불러오기</button></div>}{actionError&&<p className="analysis-error" role="alert">{actionError}</p>}
  <div className="session-navigation"><div className="session-tabs" role="tablist" aria-label="세션 상세 보기">{sessionTabs.map(([value,label],index)=><button key={value} ref={node=>{tabRefs.current[index]=node}} type="button" id={'session-tab-'+value} role="tab" aria-selected={selectedTab===value} aria-controls={'session-panel-'+(value==='activity'?'activity':'flow')} tabIndex={selectedTab===value?0:-1} onClick={()=>changeTab(value)} onKeyDown={event=>tabKey(event,index)}>{label}</button>)}</div></div></div>
  <div id="session-panel-activity" role="tabpanel" aria-labelledby="session-tab-activity" className="session-tab-content" hidden={selectedTab!=='activity'}>
   {(selectedTab==='activity'||visited.activity)&&(eventsError?<div className="analysis-error" role="alert">{eventsError} <button className="text-button" onClick={onRetryEvents}>활동 다시 불러오기</button></div>:eventsLoading?<p className="empty" role="status">활동을 불러오고 있어요…</p>:<ActivityTimeline events={events} targetId={selectedTab==='activity'?targetId:null} onClearTarget={()=>setTargetId(null)}/>)}
  </div>
  <div id="session-panel-flow" role="tabpanel" aria-labelledby={'session-tab-'+(selectedTab==='activity'?'flow':selectedTab)} className="session-tab-content" hidden={selectedTab==='activity'}>
   {(selectedTab!=='activity'||visited.flow)&&<>
    {loading&&!data?<p className="empty" role="status">분석 결과를 불러오고 있어요…</p>:session.recording_status!=='closed'?<div className="empty"><h3>지금은 활동을 기록하고 있어요</h3><p>작업을 종료하고 저장을 마치면 생각의 흐름을 분석할 수 있어요.</p></div>:data?.available===false?<div className="empty">분석 기능 설정이 필요합니다.</div>:!run?<div className="empty"><h3>기록을 생각의 흐름으로 정리해보세요</h3><p>{!eligible?'활동 전송과 저장이 끝나면 분석할 수 있어요.':data?.configured===false?'AI 분석 연결 설정이 필요합니다.':'분석하기를 누르면 주제, 질문과 결정, 다음 작업 제안을 정리해드려요.'}</p><p>AI 분석과 자동 요약에는 API 사용량이 발생해요.</p></div>:<>
     
     {['queued','processing'].includes(run.status)?<div className="analysis-progress" role="status"><span className="progress-dot"/>{run.status==='queued'?'활동 저장이 끝났어요. 분석 작업이 시작되기를 기다리고 있어요.':'활동을 주제별로 나누고 근거를 정리하고 있어요.'}<p>활동 기록 탭은 계속 확인할 수 있어요. 분석 워커가 실행 중이어야 작업이 진행됩니다.</p></div>:<AnalysisPanel key={run.id} run={run} summaryAvailable={data?.summary_available!==false} configured={data?.configured} busy={busy} onSummary={()=>act('summary')}
      onResume={eligible&&data?.configured&&!pending&&run.status==='failed'&&run.id===runs[0].id?()=>act('resume'):undefined}
      onActivity={openActivity} sourceTarget={sourceTarget?.runId===run.id?sourceTarget:null}
      section={selectedTab==='episodes'?'episodes':'flow'} onShowEpisodes={id=>{setJumpId(id||null);changeTab('episodes')}} jumpId={jumpId} onJumpDone={()=>setJumpId(null)}/>}
    </>}
   </>}
  </div>
 </section>;
}
