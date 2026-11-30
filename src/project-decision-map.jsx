'use client';

import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {FiArrowDown,FiArrowRight} from 'react-icons/fi';
import {canLinkDecisionFlow,flowTypes,layoutDecisionFlow} from '../lib/decision-flow';

const date=value=>new Date(value).toLocaleDateString('ko-KR',{year:'numeric',month:'numeric',day:'numeric',timeZone:'Asia/Seoul'});
const typeLabels={hypothesis:'가설',decision:'결정',question:'조사 질문',open_question:'남겨둔 질문'};
const statusLabels={current:'현재 결정',confirmed:'검토 완료',open:'남은 질문',superseded:'대체된 판단',resolved:'해결됨',
 rejected:'거절됨',deferred:'보류됨',recorded:'검토 전'};
const edgeLabel=edge=>flowTypes[edge.type]?.label||(edge.type==='RESOLVES'?'이 질문을 해결함':'이전 판단을 대체함');
const edgeTag=edge=>flowTypes[edge.type]?.tag||(edge.type==='RESOLVES'?'해결':'변경');
async function request(url,method,body,{signal,fallback='변경 연결을 저장하지 못했어요.'}={}){
 const response=await fetch(url,{method,signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body??{})});
 const data=await response.json();
 if(!response.ok)throw Error(data.error||fallback);
 return data;
}
function LinkEditor({from,choices,onSave,onClose,mode}){
 const [target,setTarget]=useState(''),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const to=choices.find(item=>item.id===target);
 const flow=flowTypes[mode];
 async function submit(event){
  event.preventDefault();
  if(!to||!note.trim()||busy)return;
  setBusy(true);
  setError('');
  try{
   await onSave(flow
    ?{from:from.source.objectId,to:to.source.objectId,type:mode,note}
    :{from:from.source,to:to.source,type:to.type==='open_question'?'RESOLVES':'REVISES',note});
   onClose();
  }catch(error){setError(error.message)}finally{setBusy(false)}
 }
 return <form className="decision-link-editor" onSubmit={submit} aria-label={flow?.label||'이전 기록과 연결'}>
  <label className="field">{mode==='BRANCH'?'이후 기록':'이전 기록'}<select autoFocus required value={target} onChange={event=>setTarget(event.target.value)}>
   <option value="">{flow?'연결할 기록을 선택하세요':'대체할 판단 또는 해결할 질문을 선택하세요'}</option>
   {choices.map(item=><option key={item.id} value={item.id}>{date(item.startedAt)} · {typeLabels[item.type]} · {item.text}</option>)}
  </select></label>
  <label className="field">{flow?'연결 이유':'사후 설명'}<textarea required rows={2} maxLength={500} value={note} onChange={event=>setNote(event.target.value)}
   placeholder={mode==='BRANCH'?'어떤 조건이나 이유로 이 경로를 검토했나요?':mode==='RETURNS'?'무엇을 확인하기 위해 이전 단계로 돌아갔나요?'
    :to?.type==='open_question'?'이 결정으로 질문에 어떻게 답했나요?':'어떤 이유로 이전 판단을 바꾸었나요?'}/></label>
  <div className="relation-actions">
   <button className="button" disabled={busy||!to||!note.trim()}>{busy?'저장 중…':flow?'경로 연결 저장':'변경 연결 저장'}</button>
   <button type="button" className="text-button" disabled={busy} onClick={onClose}>취소</button>
  </div>
  {error&&<p role="alert">{error}</p>}
 </form>;
}

function FlowPath({group,edges,selected,onSelect,labels}){
 const plane=useRef(null);
 const buttons=useRef(new Map());
 const marker=useId();
 const {laneById,laneCount,main}=useMemo(()=>layoutDecisionFlow(group.nodes,edges),[group,edges]);
 const [lines,setLines]=useState([]);
 useLayoutEffect(()=>{
  const host=plane.current;
  function measure(){
   const box=host.getBoundingClientRect();
   const rects=new Map([...buttons.current].map(([id,element])=>{
    const rect=element.getBoundingClientRect();
    const left=rect.left-box.left,top=rect.top-box.top;
    return [id,{left,top,right:left+rect.width,bottom:top+rect.height,x:left+rect.width/2,y:top+rect.height/2}];
   }));
   const path=points=>points.map(([x,y])=>x+','+y).join(' ');
   const first=rects.get(main[0]);
   const timeline=[{id:'start',points:path([[first.x,0],[first.x,first.top]])}];
   for(let i=1;i<main.length;i++){
    const start=rects.get(main[i-1]),end=rects.get(main[i]);
    timeline.push({id:main[i],points:path([[start.x,start.bottom],[end.x,end.top]])});
   }
   const routes=edges.map((edge,index)=>{
    // Revision and resolution links store the later decision first.
    const flow=!!flowTypes[edge.type];
    const start=rects.get(flow?edge.from:edge.to),end=rects.get(flow?edge.to:edge.from);
    if(edge.type==='BRANCH'){
     if(start.x===end.x)return {id:edge.id,edge,x:end.x,y:(start.bottom+end.top)/2,
      points:path([[start.x,start.bottom],[end.x,end.top]])};
     const x=(start.right+end.x)/2;
     return {id:edge.id,edge,x,y:start.y,points:path([[start.right,start.y],[end.x,start.y],[end.x,end.top]])};
    }
    const returns=edge.type==='RETURNS';
    const gutter=24+index%3*8;
    const x=returns?box.width-gutter:gutter;
    const startX=returns?start.right:start.left;
    const endX=returns?end.right:end.left;
    return {id:edge.id,edge,x,y:(start.y+end.y)/2,points:path([[startX,start.y],[x,start.y],[x,end.y],[endX,end.y]])};
   });
   setLines([...timeline,...routes]);
  }
  measure();
  const observer=new ResizeObserver(measure);
  observer.observe(host);
  buttons.current.forEach(button=>observer.observe(button));
  return ()=>observer.disconnect();
 },[group,edges,main]);
 return <section className="flow-topic" aria-label={group.title}>
  <h4>{group.title}</h4>
  <div className="flow-scroll" tabIndex={laneCount>1?0:undefined} aria-label={laneCount>1?'분기 지도, 가로로 스크롤 가능':undefined}>
   <div className="flow-path" ref={plane} data-branched={laneCount>1}
    style={{'--flow-lanes':laneCount}}>
    {group.nodes.map(node=><div className="flow-row" key={node.id}>
     <button type="button" id={'decision-node-'+node.id}
      className={'flow-node '+(node.type==='decision'?'flow-diamond ':'')+node.state}
      data-flow-lane={laneById.get(node.id)} style={{gridColumn:laneById.get(node.id)+1}}
      aria-pressed={selected===node.id}
      ref={element=>{if(element)buttons.current.set(node.id,element);else buttons.current.delete(node.id)}}
      onClick={()=>onSelect(node.id)}>
      <span className="flow-node-content"><strong>{typeLabels[node.type]}</strong><span>{labels[node.id]||'세부 내용 보기'}</span></span>
     </button>
     {node.state!=='recorded'&&<span className="flow-node-status" style={{gridColumn:laneById.get(node.id)+1}}>
      {statusLabels[node.state]}
     </span>}
    </div>)}
    <svg className="flow-path-edges" width="100%" height="100%" aria-hidden="true">
     <defs>{['order','change','BRANCH','RETURNS'].map(type=><marker key={type} id={marker+type}
      className={'flow-line '+type} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M0 0L8 4L0 8Z"/>
     </marker>)}</defs>
     {lines.map(({id,edge,points})=>{
      const type=edge?(flowTypes[edge.type]?edge.type:'change'):'order';
      return <polyline key={id} className={'flow-line '+type} points={points} markerEnd={'url(#'+marker+type+')'}
       data-flow-edge={edge?.type}/>;
     })}
    </svg>
    {lines.filter(line=>line.edge).map(({edge,x,y})=><button key={edge.id} type="button"
     className={'flow-relation-tag '+edge.type} aria-label={edgeLabel(edge)} style={{top:y,left:x}}
     onClick={()=>onSelect(edge.from,edge.id)}>{edgeTag(edge)}</button>)}
   </div>
  </div>
 </section>;
}

export default function ProjectDecisionMap({projectId,objective,map,onRefresh,onSource,onStart,busy,startBlocked}){
 const [editing,setEditing]=useState(''),[removing,setRemoving]=useState(''),[failure,setFailure]=useState('');
 const [selected,setSelected]=useState(''),[selectedEdge,setSelectedEdge]=useState('');
 const [summary,setSummary]=useState(null),[summaryAttempt,retrySummary]=useState(0);
 const details=useRef(null);
 const nodes=map.groups.flatMap(group=>group.nodes);
 const byId=new Map(nodes.map(node=>[node.id,node]));
 const node=byId.get(selected);
 const changes='/api/projects/'+projectId+'/decision-map/changes';
 const flowLinks='/api/projects/'+projectId+'/decision-map/flow-links';
 const hasEntries=map.groups.length>0||!!objective?.trim();
 const currentSummary=summary?.map===map&&summary.objective===objective?summary:null;
 const labels=currentSummary?.labels||{};
 const summaryLoading=hasEntries&&currentSummary?.attempt!==summaryAttempt;
 useEffect(()=>{
  if(!hasEntries)return;
  const controller=new AbortController();
  const fallback='AI 요약을 불러오지 못했어요.';
  request('/api/projects/'+projectId+'/decision-map/summaries','POST',null,{signal:controller.signal,fallback})
   .then(data=>{
    if(!controller.signal.aborted)setSummary({map,objective,attempt:summaryAttempt,labels:data.labels,
     error:data.incomplete?'일부 항목의 AI 요약을 만들지 못했어요.':''});
   }).catch(error=>{
    if(!controller.signal.aborted)setSummary(previous=>({map,objective,attempt:summaryAttempt,
     labels:previous?.map===map&&previous.objective===objective?previous.labels:{},
     error:error instanceof TypeError?fallback:error.message}));
   });
  return ()=>controller.abort();
 },[projectId,map,objective,hasEntries,summaryAttempt]);
 const consumed=new Set(map.edges.filter(edge=>edge.kind!=='flow').map(edge=>edge.to));
 const firstCurrent=map.current.at(-1);
 const edgesByGroup=useMemo(()=>new Map(map.groups.map(group=>{
  const ids=new Set(group.nodes.map(item=>item.id));
  return [group.id,map.edges.filter(edge=>ids.has(edge.from)&&ids.has(edge.to))];
 })),[map.edges,map.groups]);
 const selectedEdges=map.edges.filter(edge=>edge.from===selected||edge.to===selected)
  .sort((a,b)=>Number(b.id===selectedEdge)-Number(a.id===selectedEdge));
 const choices=node?.state==='current'?nodes.filter(candidate=>candidate.confirmed&&candidate.source.trailId&&!consumed.has(candidate.id)
  &&['hypothesis','decision','open_question'].includes(candidate.type)&&Date.parse(candidate.startedAt)<Date.parse(node.startedAt)):[];
 const branchTargets=new Set(map.edges.filter(edge=>edge.type==='BRANCH').map(edge=>edge.to));
 const returnTargets=new Set(selectedEdges.filter(edge=>edge.type==='RETURNS'&&edge.from===selected).map(edge=>edge.to));
 const flowChoices=map.flowAvailable&&node?{
  BRANCH:nodes.filter(candidate=>!branchTargets.has(candidate.id)&&canLinkDecisionFlow('BRANCH',node,candidate)),
  RETURNS:nodes.filter(candidate=>!returnTargets.has(candidate.id)&&canLinkDecisionFlow('RETURNS',node,candidate))
 }:{};
 function choose(id,edgeId=''){
  setSelected(id);
  setSelectedEdge(edgeId);
  setEditing('');
  if(window.matchMedia('(max-width: 680px)').matches)details.current?.scrollIntoView({block:'start'});
 }
 function focusNode(id){
  const button=document.getElementById('decision-node-'+id);
  button?.scrollIntoView({block:'center'});
  button?.focus({preventScroll:true});
  setSelected(id);
  setSelectedEdge('');
  setEditing('');
 }
 async function save(body){
  await request(flowTypes[body.type]?flowLinks:changes,'POST',body);
  onRefresh();
 }
 async function remove(edge){
  if(removing||!window.confirm('이 연결을 삭제할까요?'))return;
  setRemoving(edge.id);
  setFailure('');
  const endpoint=edge.kind==='flow'?flowLinks:changes;
  try{await request(endpoint+'/'+edge.id,'DELETE');onRefresh()}catch(error){setFailure(error.message)}finally{setRemoving('')}
 }
 return <div className="decision-map">
  <div className="decision-map-toolbar">
   <span>↓ 기록 순서 · <span className="flow-legend branch">분기</span> · <span className="flow-legend returns">되돌아감</span> · 변경·해결</span>
   {firstCurrent&&<button type="button" className="button secondary" onClick={()=>focusNode(firstCurrent.id)}>현재 결정으로 이동 <FiArrowDown aria-hidden="true"/></button>}
  </div>
  {summaryLoading?<p className="activity-muted decision-map-summary-status" role="status">AI가 지도에 표시할 문구를 요약하고 있어요…</p>
   :currentSummary?.error&&<p className="activity-muted decision-map-summary-status" role="status">{currentSummary.error}{' '}
    <button type="button" className="text-button" onClick={()=>retrySummary(value=>value+1)}>다시 요약</button>
   </p>}
  <div className="decision-map-workspace">
   <div className="decision-canvas" aria-label="프로젝트 플로차트">
    <div className="flow-terminal start"><span aria-hidden="true"/><strong>프로젝트 시작</strong>
     {map.firstSession&&<time dateTime={map.firstSession.startedAt}>{date(map.firstSession.startedAt)}</time>}</div>
    {!!objective?.trim()&&<button type="button" className="flow-objective flow-objective-button"
     aria-pressed={selected==='objective'} onClick={()=>choose('objective')}>
     <strong>프로젝트 목표</strong>{labels.objective&&<span>{labels.objective}</span>}
    </button>}
    {map.groups.length===0&&<p className="flow-objective">표시할 판단 기록이 없어요.</p>}
    {map.groups.map(group=><FlowPath key={group.id} group={group} edges={edgesByGroup.get(group.id)} selected={selected} onSelect={choose} labels={labels}/>)}
    <span className="flow-order-arrow" aria-hidden="true"/>
    <div className="flow-terminal end"><span aria-hidden="true"/><strong>현재</strong><small>검토된 남은 질문 {map.openQuestions.length}개</small></div>
   </div>
   <aside ref={details} className="decision-map-details" aria-label="판단 세부 정보">
    {failure&&<p role="alert" className="analysis-error">{failure}</p>}
    {selected==='objective'&&objective?<><h4>프로젝트 목표</h4><p>{objective}</p></>:node?<>
     <p className="activity-muted"><time dateTime={node.startedAt}>{date(node.startedAt)}</time> · {statusLabels[node.state]}</p>
     <h4>{typeLabels[node.type]}</h4><p>{node.text}</p>
     {node.note&&<p>사후 메모 · {node.note}</p>}
     <div className="relation-actions">
      <button type="button" className="text-button" onClick={()=>onSource(node.source)}>원문 보기 <FiArrowRight aria-hidden="true"/></button>
      {node.state==='open'&&<button type="button" className="text-button" onClick={()=>onStart(node)} disabled={busy||!!startBlocked}>이 질문으로 새 작업 시작</button>}
      {choices.length>0&&!editing&&<button type="button" className="text-button" onClick={()=>setEditing('change')}>이전 기록과 연결</button>}
      {!editing&&Object.entries(flowChoices).map(([type,targets])=>targets.length>0&&<button key={type} type="button"
       className="text-button" onClick={()=>setEditing(type)}>{flowTypes[type].tag} 연결 추가</button>)}
     </div>
     {map.flowAvailable===false&&<p className="activity-muted">분기·되돌아가기 연결은 지도 경로 DB를 적용하면 사용할 수 있어요.</p>}
     {node.state==='open'&&startBlocked&&<p className="activity-muted">{startBlocked}</p>}
     {editing&&<LinkEditor key={node.id+editing} from={node} mode={editing}
      choices={flowChoices[editing]||choices} onSave={save} onClose={()=>setEditing('')}/>}
     {selectedEdges.map(edge=><section className="decision-edge" key={edge.id}>
      <strong>{edgeLabel(edge)}</strong>
      <button type="button" className="text-button" onClick={()=>focusNode(edge.from===node.id?edge.to:edge.from)}>
       {byId.get(edge.from===node.id?edge.to:edge.from)?.text}
      </button>
      <p>{edge.kind==='flow'?'연결 이유':edge.kind==='retrospective'?'사후 설명':'변경 근거'} · {edge.note}</p>
      <div className="relation-actions">
       {edge.source&&<button type="button" className="text-button" onClick={()=>onSource(edge.source)}>변경 근거 원문 보기</button>}
       {edge.manual&&<button type="button" className="text-button" disabled={!!removing} onClick={()=>remove(edge)}>연결 삭제</button>}
      </div>
     </section>)}
    </>:<><h4>판단 세부 정보</h4><p>도형을 선택하면 판단과 근거를 확인할 수 있어요.</p>
     {!firstCurrent&&<p className="activity-muted">세션 Trail에서 확인한 결정이 생기면 지도에 강조됩니다.</p>}</>}
    {map.unchartedSessions.length>0&&<details className="decision-map-uncharted">
     <summary>표시할 판단이 없는 세션 · {map.unchartedSessions.length}개</summary>
     <ul>{map.unchartedSessions.map(session=><li key={session.id}><button type="button" className="text-button" onClick={()=>onSource({sessionId:session.id})}>{date(session.startedAt)} 세션 열기</button></li>)}</ul>
    </details>}
    {map.inactiveChanges.length>0&&<details className="decision-map-uncharted"><summary>지도에서 제외된 연결</summary><ul>
     {map.inactiveChanges.map(edge=><li key={edge.id}>{edge.note} <button type="button" className="text-button" disabled={!!removing} onClick={()=>remove(edge)}>연결 삭제</button></li>)}
    </ul></details>}
   </aside>
  </div>
 </div>;
}
