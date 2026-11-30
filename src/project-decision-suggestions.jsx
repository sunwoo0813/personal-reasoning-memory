'use client';

import {useEffect,useState} from 'react';

const date=value=>new Date(value).toLocaleDateString('ko-KR',{month:'long',day:'numeric',timeZone:'Asia/Seoul'});
const isPending=status=>['queued','processing'].includes(status);

function Source({title,node,onSource}){
 return <div className="decision-suggestion-source">
  <h5>{title} <time dateTime={node.startedAt}>{date(node.startedAt)}</time></h5>
  <p>{node.text}</p>
  <blockquote>{node.source.ref.quote}</blockquote>
  <button type="button" className="text-button" onClick={()=>onSource(node.source)}>{title} 원문 보기</button>
 </div>;
}

export default function ProjectDecisionSuggestions({projectId,onSource,onApproved}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(''),[revision,setRevision]=useState(0);
 const url='/api/projects/'+projectId+'/decision-map/suggestions';
 const refresh=()=>setRevision(value=>value+1);
 useEffect(()=>{
  const controller=new AbortController();
  let timer;
  async function load(){
   try{
    const response=await fetch(url,{cache:'no-store',signal:controller.signal});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'변경 제안을 불러오지 못했어요.');
    if(!controller.signal.aborted){
     setData(result);
     if(result.available)timer=setTimeout(load,isPending(result.status)?3000:12000);
    }
   }catch(error){
    if(!controller.signal.aborted)setError(error.message);
   }
  }
  load();
  return ()=>{controller.abort();clearTimeout(timer)};
 },[url,revision]);

 async function submit(id,action){
  setBusy(id||'scan');
  setError('');
  try{
   const response=await fetch(url+(id?'/'+id:''),{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(action?{action}:{})});
   const result=await response.json();
   if(!response.ok)throw Error(result.error||'변경 제안을 처리하지 못했어요.');
   if(id)setData(previous=>({...previous,suggestions:previous.suggestions.filter(item=>item.id!==id)}));
   else setData(previous=>({...previous,status:result.status}));
   if(action==='approved')onApproved();
   refresh();
  }catch(error){
   setError(error.message);
  }finally{
   setBusy('');
  }
 }
 if(data?.available===false||!data&&!error)return null;
 const {status,suggestions=[]}=data||{};
 return <section className="decision-suggestions" aria-labelledby="decision-suggestions-title">
  <header>
   <h3 id="decision-suggestions-title">세션 간 변경 제안{suggestions.length?' '+suggestions.length+'건':''}</h3>
   {data?.available&&!isPending(status)&&<button type="button" className="text-button" disabled={!!busy}
    onClick={()=>submit()}>{status==='failed'?'다시 시도':'제안 찾기'}</button>}
  </header>
  {error&&<p className="analysis-error" role="alert">{error} <button type="button" className="text-button"
   onClick={()=>{setError('');refresh()}}>새로고침</button></p>}
  {isPending(status)&&<p className="activity-muted" role="status">새 결정과 이전 기록을 비교하고 있어요.</p>}
  {status==='failed'&&<p className="activity-muted">변경 제안을 만들지 못했어요.</p>}
  {!suggestions.length&&!isPending(status)&&status!=='failed'&&<p className="activity-muted">
   {status==='complete'?'확인할 변경 제안이 없어요.':'제안 찾기를 누르면 이전 세션과 비교해 변경 가능성을 확인해요.'}
  </p>}
  {suggestions.map(item=><details className="decision-suggestion" key={item.id}>
   <summary><span>{item.type==='RESOLVES'?'남은 질문 해결':'이전 판단 변경'}</span> {item.reason}</summary>
   <div className="decision-suggestion-sources">
    <Source title="이전 기록" node={item.to} onSource={onSource}/>
    <Source title="이후 결정" node={item.from} onSource={onSource}/>
   </div>
   {!item.canApprove&&<p className="activity-muted">두 기록을 세션 Trail에서 확인한 뒤 승인할 수 있어요.</p>}
   <div className="relation-actions">
    <button type="button" className="button secondary" disabled={!!busy||!item.canApprove}
     onClick={()=>submit(item.id,'approved')}>승인하고 지도에 추가</button>
    <button type="button" className="text-button" disabled={!!busy} onClick={()=>submit(item.id,'dismissed')}>제안 제외</button>
   </div>
  </details>)}
 </section>;
}
