'use client';
import {useEffect,useRef,useState} from 'react';
import {FiBookOpen,FiClock,FiLayers,FiArrowUpRight,FiChevronRight,FiExternalLink,FiX} from 'react-icons/fi';
import SessionTrail from './session-trail';
import {ObjectRelations, RelationEditor, RelationJobStatus, VerificationPanel, relationRequest, useRunRelations} from './run-relations';
import {relationFieldLabels as fields} from '../lib/relation-types';
import {objectLabels,speakerLabels,objectGroup,quoteParts,summaryStatusLabels,summaryProgressLabels} from '../lib/analysis-view';

export async function analysisRequest(url,method='GET',signal,body={}){
 const response=await fetch(url,{method,signal,cache:'no-store',headers:{'Content-Type':'application/json'},...(method==='POST'?{body:JSON.stringify(body)}:{})});
 const data=await response.json();if(!response.ok)throw Error(data.error||'분석 결과를 불러오지 못했습니다.');return data;
}
const date=value=>new Date(value).toLocaleString('ko-KR');
function EvidenceList({item,onSource}){
 return <details className="analysis-evidence-list" open={item.highlighted||undefined}><summary>근거 {item.object_evidence_links.length}개</summary>{item.object_evidence_links.map(ref=><div className="analysis-evidence" key={ref.id}><blockquote>{ref.quote}</blockquote><button className="text-button" onClick={event=>onSource(ref,event.currentTarget)}>저장된 원문 확인 <FiExternalLink aria-hidden="true"/></button></div>)}</details>;
}
export function SourceDrawer({runId,source,onClose,onActivity}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[reload,setReload]=useState(0);
 const dialog=useRef(null),firstMatch=useRef(null);
 useEffect(()=>{const node=dialog.current;if(!node.open)node.showModal();return()=>{if(node.open)node.close()}},[]);
 useEffect(()=>{
  const controller=new AbortController();setData(null);setError('');
  analysisRequest(`/api/analysis/${runId}/source/${source.ref.event_id}`,'GET',controller.signal).then(next=>{if(!controller.signal.aborted)setData(next)}).catch(e=>{if(!controller.signal.aborted)setError(e.message)});
  return()=>controller.abort();
 },[runId,source.ref.event_id,reload]);
 useEffect(()=>{firstMatch.current?.scrollIntoView?.({block:'center'})},[data,source.ref]);
 const content=data?.event_contents?.content_jsonb;
 const value=typeof content==='string'&&source.ref.field==='text'?content:content?.[source.ref.field];
 function close(){dialog.current?.close();onClose()}
 function openActivity(){dialog.current?.close();onActivity(source.ref.event_id)}
 let marked=false;
 return <dialog ref={dialog} className="analysis-source source-drawer" aria-labelledby="source-title" onCancel={event=>{event.preventDefault();close()}}>
  <header className="panel-head"><div><p className="eyebrow">분석 당시 저장된 기록</p><h3 id="source-title">근거 원문</h3></div><button className="icon-button" aria-label="원문 닫기" onClick={close}><FiX/></button></header>
  {data&&<><p className="source-metadata">{data.metadata?.title||data.source||'저장된 활동'}<br/>{date(data.started_at)} · {fields[source.ref.field]||'원문'}</p><p className="analysis-note">강조된 문장과 앞뒤 맥락을 함께 확인하세요.</p></>}
  <div className="source-scroll" aria-busy={!data&&!error}>
   {error?<div role="alert"><p>{error}</p><button className="text-button" onClick={()=>setReload(value=>value+1)}>원문 다시 불러오기</button></div>:!data?<p role="status">원문을 불러오고 있어요…</p>:typeof value!=='string'?<p>이 필드의 원문이 없습니다.</p>:<><div className="source-text">{quoteParts(value,source.ref.quote).map((part,index)=>{
    if(!part.matched)return <span key={index}>{part.text}</span>;
    const ref=marked?undefined:firstMatch;marked=true;return <mark key={index} ref={ref}>{part.text}</mark>;
   })}</div>{!value.includes(source.ref.quote)&&<p className="analysis-error">저장된 인용 위치를 찾지 못했습니다. 원문을 확인해주세요.</p>}</>}
  </div>
  <footer className="source-footer"><button className="button secondary" onClick={openActivity}>활동 기록에서 보기 <FiChevronRight aria-hidden="true"/></button></footer>
 </dialog>;
}
function SummaryEntries({items,empty,numbered=false}){
 if(!items?.length)return <p className="summary-empty">{empty}</p>;
 const List=numbered?'ol':'ul';
 return <List className={'summary-entries'+(numbered?' summary-entries-numbered':'')}>{items.map((item,index)=><li key={index}>{numbered&&<span className="summary-step" aria-hidden="true">{String(index+1).padStart(2,'0')}</span>}<p>{item.text}</p></li>)}</List>;
}
function SummaryState({run,available,configured,busy,onRequest}){
 const job=run.summary;
 if(!available)return <div className="recap-state-card"><p className="analysis-note">요약 기능 설정이 필요합니다. 기존 분석 결과는 아래에서 확인할 수 있어요.</p></div>;
 if(!job)return <div className="recap-state-card"><p>주제와 결정, 이어서 확인할 질문을 한눈에 정리해보세요.</p><button className="button secondary" disabled={busy||!configured} onClick={onRequest}>요약 만들기</button></div>;
 if(job.status==='complete')return null;
 return <div className="recap-state-card summary-state"><p role="status">{job.status==='processing'?(summaryProgressLabels[job.progress?.stage]||summaryStatusLabels.processing):summaryStatusLabels[job.status]}</p>{job.status==='failed'?<><p className="analysis-note">분석 결과는 주제별 생각의 흐름에서 계속 확인할 수 있어요.</p><details className="analysis-boundary"><summary>실패 이유</summary><p>{job.error}</p></details><button className="button secondary" disabled={busy||!configured} onClick={onRequest}>요약만 다시 시도</button></>:<p className="analysis-note">기다리는 동안 주제별 분석 결과를 읽을 수 있어요.</p>}</div>;
}
function EpisodeCard({episode,index,onSource,targetId,renderRelations}){
 const groups=[['questions','내 질문'],['decisions','내 결정'],['open_questions','남은 질문'],['other','그 밖의 생각과 자료']];
 return <details className="analysis-episode episode-card" open={index===0||episode.reasoning_objects.some(item=>item.id===targetId)||undefined}><summary className="episode-heading"><span className="episode-number">{String(episode.sequence).padStart(2,'0')}</span><span><h3>{episode.title}</h3><p>{episode.goal}</p><span className="activity-muted">사고 요소 {episode.reasoning_objects.length}개</span></span><FiChevronRight className="episode-chevron" aria-hidden="true"/></summary><div className="episode-body"><details className="analysis-boundary"><summary>주제를 나눈 이유</summary><p>{episode.boundary_reason}</p></details>
  {!episode.reasoning_objects.length?<p className="analysis-note">이 구간에서 원문으로 뒷받침되는 사고 요소를 찾지 못했어요.</p>:groups.map(([key,title])=>{
   const items=episode.reasoning_objects.filter(item=>objectGroup(item)===key);
   return items.length?<section className="reasoning-group" key={key}><h4>{title}</h4>{items.map(item=><article className="analysis-object" id={'reasoning-'+item.id} key={item.id} tabIndex={-1}><div className="analysis-object-meta"><strong>{objectLabels[item.type]}</strong><span className={'speaker-tag '+item.speaker}>{speakerLabels[item.speaker]}</span></div><p>{item.text}</p><EvidenceList item={{...item,highlighted:targetId===item.id}} onSource={onSource}/>{renderRelations(item)}</article>)}</section>:null;
  })}
 </div></details>;
}
export default function AnalysisPanel({run,summaryAvailable,configured,busy,onSummary,onResume,onActivity,sourceTarget}){
 const [source,setSource]=useState(null);
 const [view,setView]=useState(null),[jump,setJump]=useState(null);
 const cardRefs=useRef({}),backRef=useRef(null),lastView=useRef(null);
 const [editor,setEditor]=useState(null),[deleting,setDeleting]=useState(null),[relationError,setRelationError]=useState(''),[relationNotice,setRelationNotice]=useState('');
 const relations=useRunRelations(run);
 const items=(run.episodes||[]).flatMap(episode=>episode.reasoning_objects.map(item=>({...item,topic:episode.title})));
 function jumpToObject(id){
  const node=document.getElementById('reasoning-'+id);
  const episode=node?.closest('details.episode-card');
  if(episode)episode.open=true;
  node?.focus();
  node?.scrollIntoView?.({block:'center'});
 }
 function openSource(ref,trigger){setSource({ref,trigger})}
 function closeEditor(){editor?.trigger?.focus();setEditor(null)}
 function addRelation(item,trigger){
  setRelationNotice('');
  setEditor({item,trigger});
 }
 async function removeRelation(id,objectId){
  if(deleting||!window.confirm('이 관계를 삭제할까요?'))return;
  setDeleting(id);
  setRelationError('');
  setRelationNotice('');
  try{
   await relationRequest('/api/analysis/'+run.id+'/relations/'+id,{method:'DELETE'});
   relations.remove(id);
   jumpToObject(objectId);
   setRelationNotice('관계를 삭제했어요.');
  }catch(error){setRelationError(error.message)}
  finally{setDeleting(null)}
 }
 function renderRelations(item){
  return relations.available&&<ObjectRelations item={item} items={items} relations={relations.relations} reviews={relations.reviews}
   onAdd={addRelation} onSource={openSource} onJump={jumpToObject} onDelete={removeRelation} deleting={deleting}/>;
 }
 const result=run.summary?.status==='complete'?run.summary.result:null;
 const episodeCount=(run.episodes||[]).length,objectCount=items.length;
 const entryCount=name=>result?.[name]?.length||0;
 const cards=[
  entryCount('overview')>0&&{key:'overview',title:'한눈에 돌아보기',Icon:FiBookOpen,text:result.overview[0].text,meta:'항목 '+entryCount('overview')+'개'},
  entryCount('topics')>0&&{key:'topics',title:'살펴본 주제',Icon:FiLayers,text:result.topics.map(topic=>topic.text).join(' · '),meta:'주제 '+entryCount('topics')+'개'},
  entryCount('suggestions')>0&&{key:'next',title:'이어서 해볼 일',Icon:FiArrowUpRight,badge:'AI 제안',text:result.suggestions[0].text,meta:'제안 '+entryCount('suggestions')+'개'},
  {key:'episodes',title:'주제별 생각의 흐름',Icon:FiClock,
   text:episodeCount?String(run.episodes[0].sequence).padStart(2,'0')+' '+run.episodes[0].title+(episodeCount>1?' 외 '+(episodeCount-1)+'개 주제':''):'이 분석에서 찾은 주제가 없어요.',
   meta:'주제 '+episodeCount+'개 · 사고 요소 '+objectCount+'개'}
 ].filter(Boolean);
 const details={
  overview:{title:'한눈에 돌아보기',sub:'이번 작업에서 생각이 어떻게 흘렀는지 요약해요.'},
  topics:{title:'살펴본 주제',sub:'이번 작업에서 다룬 주제예요.'},
  next:{title:'이어서 해볼 일',sub:'이번 기록을 바탕으로 제안한 다음 작업이에요.',badge:'AI 제안'},
  episodes:{title:'주제별 생각의 흐름',sub:'주제를 펼쳐 질문과 결정, 근거를 확인하세요. 총 '+episodeCount+'개 주제예요.'}
 };
 const activeView=view&&details[view]&&(view==='episodes'||entryCount(view==='next'?'suggestions':view)>0)?view:null;
 const openView=name=>{lastView.current=name;setView(name)};
 useEffect(()=>{
  if(activeView)backRef.current?.focus();
  else if(lastView.current)cardRefs.current[lastView.current]?.focus();
 },[activeView]);
 function showObject(id){lastView.current=null;setView('episodes');setJump(id)}
 useEffect(()=>{if(activeView==='episodes'&&jump){jumpToObject(jump);setJump(null)}},[activeView,jump]);
 const openedTarget=useRef(null);
 useEffect(()=>{
  if(!sourceTarget||openedTarget.current===sourceTarget)return;
  const item=run.episodes?.flatMap(episode=>episode.reasoning_objects).find(item=>item.id===sourceTarget.objectId);
  const ref=sourceTarget.ref?{...sourceTarget.ref,id:'project-'+sourceTarget.ref.event_id}:item?.object_evidence_links.find(ref=>ref.id===sourceTarget.evidenceId);
  if(!ref)return;
  openedTarget.current=sourceTarget;
  setView('episodes');
  const trigger=document.getElementById('reasoning-'+sourceTarget.objectId)?.querySelector('.analysis-evidence button');
  setSource({ref,trigger});
 },[run,sourceTarget]);
 function closeSource(){const button=source?.trigger;setSource(null);button?.focus()}
 return <div className="analysis-content">
  {run.status==='failed'&&<div className="analysis-error" role="alert"><strong>분석을 완료하지 못했어요.</strong><p>{run.error}</p>
   {onResume&&<button type="button" className="text-button" disabled={busy} onClick={onResume}>이어서 분석</button>}
   <p>상단의 다시 분석으로 새 분석을 요청할 수 있어요.</p>
  </div>}
  {run.status==='complete'&&(activeView?<div className="memory-detail">
   <nav className="memory-crumb" aria-label="현재 위치">
    <button type="button" ref={backRef} onClick={()=>setView(null)}>작업 회고</button>
    <FiChevronRight aria-hidden="true"/><span aria-current="page">{details[activeView].title}</span>
   </nav>
   <h3>{details[activeView].title}{details[activeView].badge&&<span className="summary-card-badge">{details[activeView].badge}</span>}</h3>
   <p className="memory-detail-sub">{details[activeView].sub}</p>
   {activeView==='overview'&&<SummaryEntries items={result.overview} empty="원문으로 뒷받침되는 사고 요소가 없어 회고를 작성하지 않았어요."/>}
   {activeView==='topics'&&<SummaryEntries items={result.topics} empty="추출된 주제가 없어요."/>}
   {activeView==='next'&&<SummaryEntries items={result.suggestions} numbered empty="추가로 제안할 작업이 없어요."/>}
   {activeView==='episodes'&&<>
    <SessionTrail runId={run.id} verification={relations.verificationJob} onSource={openSource}/>
    {relations.available===false&&items.length>1&&<p className="analysis-note">관계를 추가하려면 관계 기능 DB 설정이 필요해요.</p>}
    <RelationJobStatus relations={relations} synthetic={run.model==='synthetic-demo'}/>
    <VerificationPanel relations={relations} onSource={openSource} onJump={jumpToObject}/>
    {relations.error&&<p className="analysis-error" role="alert">{relations.error} <button type="button" className="text-button" onClick={relations.retry}>관계 다시 불러오기</button></p>}
    {relationError&&<p className="analysis-error" role="alert">{relationError}</p>}
    {relationNotice&&<p className="analysis-note" role="status">{relationNotice}</p>}
    {editor&&<RelationEditor key={editor.item.id} runId={run.id} from={editor.item} items={items} onCancel={closeEditor}
     onSave={relation=>{relations.add(relation);closeEditor();setRelationNotice('관계를 저장했어요.');}}/>}
    {run.episodes.map((episode,index)=><EpisodeCard key={episode.id} episode={episode} index={index} targetId={sourceTarget?.objectId} onSource={openSource} renderRelations={renderRelations}/>)}
   </>}
  </div>:<>
   {run.omitted_objects>0&&<p className="analysis-note" role="status">
    근거를 확인하지 못한 후보 {run.omitted_objects}개가 결과에서 제외됐어요. 저장된 원문은 활동 기록에서 볼 수 있어요.
   </p>}
   {run.limited_objects>0&&<p className="analysis-note" role="status">
    결정과 남은 질문을 우선 반영했어요. 주제별 결과 한도로 추가 후보 {run.limited_objects}개가 제외됐어요.
   </p>}
   <SummaryState run={run} available={summaryAvailable} configured={configured} busy={busy} onRequest={onSummary}/>
   {result&&<section className="memory-next" aria-label="이번 작업의 결론">
    {[['내가 정한 것',result.decisions,'기록에서 확인되는 내 결정이 없어요.'],['남은 질문',result.open_questions,'기록에서 확인되는 미해결 질문이 없어요.']].map(([label,entries,empty],index)=>{
     const entry=entries?.[0];
     return <div key={label}>
      {index>0&&<hr/>}
      <p className="memory-kicker">{label}</p>
      {entry?<><p className={index?'memory-question-text':'memory-lead'}>{entry.text}</p>
       {entry.object_ids?.[0]&&<div className="memory-meta"><button type="button" className="evidence-link" onClick={()=>showObject(entry.object_ids[0])}>근거 <FiChevronRight aria-hidden="true"/></button></div>}</>
       :<p className="summary-empty">{empty}</p>}
     </div>;
    })}
   </section>}
   <div className="memory-cards session-cards">{cards.map(({key,title,Icon,badge,text,meta})=>
    <button key={key} type="button" className="memory-summary-card" ref={node=>{cardRefs.current[key]=node}} onClick={()=>openView(key)}>
     <span className="summary-card-top"><span className="summary-card-icon" aria-hidden="true"><Icon size={16}/></span><b>{title}</b>{badge&&<span className="summary-card-badge">{badge}</span>}<FiChevronRight className="summary-card-go" aria-hidden="true"/></span>
     <span className="summary-card-text">{text}</span>
     <span className="summary-card-meta">{meta}</span>
    </button>)}</div>
  </>)}
  {run.status==='complete'&&<p className="analysis-disclaimer">자동으로 정리한 결과예요. 원문 인용과 내용의 타당성은 구분되며, AI 제안은 내 결정으로 간주하지 않아요.</p>}
  {source&&<SourceDrawer key={source.ref.id} runId={run.id} source={source} onClose={closeSource} onActivity={id=>{setSource(null);onActivity(id)}}/>}
 </div>;
}
