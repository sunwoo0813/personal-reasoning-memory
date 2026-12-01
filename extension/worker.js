const LOCAL_URLS=['http://localhost:3000/','http://127.0.0.1:3000/','http://localhost:3001/','http://127.0.0.1:3001/'];
const HOSTED_URL='https://personal-reasoning-memory.vercel.app/';
const APP_URLS=[...LOCAL_URLS,HOSTED_URL];
let operation=Promise.resolve();
const serial=fn=>{const next=operation.then(fn,fn);operation=next.catch(()=>{});return next};
function openDb(){return new Promise((resolve,reject)=>{const r=indexedDB.open('prm-capture',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function read(){const db=await openDb();return new Promise((resolve,reject)=>{const t=db.transaction('state','readonly'),q=t.objectStore('state').get('capture');q.onsuccess=()=>resolve(q.result||{deviceId:crypto.randomUUID(),blocked:[],session:null,queue:[],ids:[],seq:0,paused:false,openPage:null,chats:{}});q.onerror=()=>reject(q.error)})}
async function write(data){const db=await openDb();return new Promise((resolve,reject)=>{const t=db.transaction('state','readwrite');t.objectStore('state').put(data,'capture');t.oncomplete=resolve;t.onerror=()=>reject(t.error)})}
const now=()=>new Date().toISOString();
function safeUrl(value){try{const u=new URL(value);for(const key of [...u.searchParams.keys()])if(/token|secret|password|auth|session|key|code/i.test(key))u.searchParams.delete(key);u.hash='';return u.toString()}catch{return ''}}
async function api(s,path,method='GET',body={}){const tabs=await chrome.tabs.query({url:(s.appUrl?[s.appUrl]:LOCAL_URLS).map(url=>url+'*')});for(const tab of tabs){try{const r=await chrome.tabs.sendMessage(tab.id,{channel:'prm-api',path,method,body});if(r?.ok)return r.body;if(r?.body?.error)throw Error(r.body.error)}catch(e){if(e.message&&!e.message.includes('Receiving end'))throw e}}throw Error('이 작업을 시작한 PRM 웹사이트를 열어주세요.')}
function blocked(state,url){try{const u=new URL(url);return u.protocol!=='https:'||u.origin===new URL(HOSTED_URL).origin||state.blocked.some(h=>u.hostname===h||u.hostname.endsWith('.'+h))}catch{return true}}
function searchResultsPage(url){try{const u=new URL(url);return u.hostname==='www.google.com'&&u.pathname==='/search'}catch{return false}}
function append(s,type,started,ended,source,ref,content,metadata={},capture_status='complete'){
 if(!s.session||s.paused||s.closing)return;
 const id=crypto.randomUUID();s.seq++;s.ids.push(id);
 s.queue.push({client_event_id:id,device_id:s.deviceId,client_seq:s.seq,event_type:type,started_at:started,ended_at:ended,source,source_ref:ref,content,metadata,capture_status});
}
async function flush(s){if(!s.session||!s.queue.length)return;const batch=s.queue.slice(0,s.appUrl===HOSTED_URL?5:50),r=await api(s,'sessions/'+s.session.id+'/events','POST',{events:batch});const done=new Set(r.items.filter(x=>x.status==='saved'||x.status==='duplicate').map(x=>x.client_event_id));s.queue=s.queue.filter(x=>!done.has(x.client_event_id));s.lastError=r.items.find(x=>x.status==='error')?.message||null}
async function inspectActivePage(s){try{const win=await chrome.windows.getLastFocused();const [tab]=await chrome.tabs.query({active:true,windowId:win.id});if(!tab?.url)return '활성 탭을 확인할 수 없습니다.';if(blocked(s,tab.url))return '현재 페이지는 수집 제외 또는 지원하지 않는 주소입니다.';try{const result=await chrome.tabs.sendMessage(tab.id,{channel:'capture-command',type:'snapshot'});return result?.excluded?'현재 페이지는 민감 정보 보호 설정으로 제외됐습니다.':'현재 페이지에 수집 스크립트가 연결돼 있습니다.'}catch{return '현재 페이지에 수집 스크립트가 없습니다. 페이지를 새로고침하세요.'}}catch{return '활성 탭 상태를 확인할 수 없습니다.'}}
async function pageSnapshot(tabId){
 try{return await chrome.tabs.sendMessage(tabId,{channel:'capture-command',type:'snapshot'})}
 catch(firstError){
  if(!chrome.scripting)throw firstError;
  await chrome.scripting.executeScript({target:{tabId},files:['capture.js']});
  return chrome.tabs.sendMessage(tabId,{channel:'capture-command',type:'snapshot'});
 }
}
async function endPage(s,at=now()){const p=s.openPage;if(!p)return;s.openPage=null;let snapshot={};try{snapshot=await chrome.tabs.sendMessage(p.tabId,{channel:'capture-command',type:'snapshot'})}catch{};if(snapshot.excluded)return;if(snapshot.url!==safeUrl(p.url))snapshot=p.snapshot||{};const end=new Date(Math.max(Date.parse(p.start),Date.parse(at))).toISOString();const text=typeof snapshot.text==='string'?snapshot.text:null;append(s,'page_view',p.start,end,'web',{url:safeUrl(p.url),tab_id:p.tabId},text?{text,extracted_at:snapshot.extracted_at,extractor_version:snapshot.extractor_version}:null,{title:snapshot.title||p.title,active_seconds:Math.max(0,Math.round((Date.parse(end)-Date.parse(p.start))/1000)),scroll_max_ratio:snapshot.scroll||0,parser_version:snapshot.extractor_version||'1.0',extraction_status:snapshot.extraction_status||'unavailable',truncated:!!snapshot.truncated},text?(snapshot.truncated?'partial':'complete'):'metadata_only')}
async function switchPage(s,selectedTab,at=now()){if(selectedTab&&s.openPage?.tabId===selectedTab.id&&safeUrl(s.openPage.url)===safeUrl(selectedTab.url))return;await endPage(s,at);if(!s.session||s.paused||s.closing)return;let tab=selectedTab;if(tab===undefined){const win=await chrome.windows.getLastFocused();if(!win.focused)return;[tab]=await chrome.tabs.query({active:true,windowId:win.id});}if(!tab||blocked(s,tab.url)||searchResultsPage(tab.url))return;let snapshot;try{snapshot=await pageSnapshot(tab.id)}catch{s.diagnostics ||= {};s.diagnostics.page_unavailable=(s.diagnostics.page_unavailable||0)+1;return}if(snapshot?.excluded){s.diagnostics ||= {};s.diagnostics.page_excluded=(s.diagnostics.page_excluded||0)+1;return}if(!snapshot||snapshot.url!==safeUrl(tab.url)){s.diagnostics ||= {};s.diagnostics.page_changed=(s.diagnostics.page_changed||0)+1;return}s.openPage={tabId:tab.id,url:tab.url,title:tab.title,start:at,snapshot};
 try { if(new URL(tab.url).hostname==='chatgpt.com') { const chat=await chrome.tabs.sendMessage(tab.id,{channel:'capture-command',type:'chat-snapshot'}); if(!chat.excluded)processChat(s,tab.id,chat,now()); } }catch{}
}
function finalizeChat(s, chat) { if(!chat?.draft)return; const d=chat.draft; const truncated=!!(d.questionTruncated||d.responseTruncated); const captured=!!(d.question?.trim()&&d.response?.trim()&&!truncated); append(s,'llm_exchange',d.started,d.completedAt||now(),'chatgpt',{url:d.url,tab_id:d.tabId,user_message_id:d.userId,assistant_message_id:d.assistantId||null},{question:d.question,response:d.response||null},{parser_version:'1.0',completion_observed:!!d.complete,completion_method:d.completionMethod||null,truncated,identity_unverified:!!(d.userId?.startsWith('local-dom-')||d.assistantId?.startsWith('local-dom-'))},captured?'complete':'partial'); chat.draft=null; }
function processChat(s,tabId,m,at){
 const key=String(tabId),messages=Array.isArray(m.messages)?m.messages:[];
 let chat=s.chats[key];
 if(chat && chat.url!==m.url){try{const old=new URL(chat.url),next=new URL(m.url);if((old.pathname==='/'||old.pathname.includes('local-chatgpt'))&&next.pathname.startsWith('/c/')){chat.url=m.url;if(chat.draft)chat.draft.url=m.url}}catch{}}
 if(!chat||chat.url!==m.url){if(chat)finalizeChat(s,chat);chat=s.chats[key]={url:m.url,documentId:m.documentId,seen:messages.map(x=>x.id).filter(Boolean),draft:null,armed:false};return;}
 if(m.documentId && chat.documentId!==m.documentId){chat.documentId=m.documentId;chat.seen=messages.map(x=>x.id).filter(Boolean);chat.armed=false;}
 chat.seen ||= [];
 if(chat.armed){
  const normalize=text=>(text||'').replace(/\s+/g,' ').trim();
  const candidate=messages.filter(x=>x.role==='user'&&x.id&&!chat.seen.includes(x.id)&&(!chat.expectedPrompt||normalize(x.text)===normalize(chat.expectedPrompt))).at(-1);
  if(candidate){if(chat.draft)finalizeChat(s,chat);chat.draft={url:m.url,tabId,userId:candidate.id,question:candidate.text,questionTruncated:!!candidate.truncated||!!chat.promptTruncated,started:chat.submittedAt||at,response:null,assistantId:null,sawStreaming:false,complete:false};chat.armed=false;chat.expectedPrompt=null;}
 }
 // While waiting for the submitted prompt, a newly mounted user node may
 // still be empty or incomplete. Keep it eligible on the next snapshot.
 for(const x of messages)if(x.id&&!chat.seen.includes(x.id)&&!(chat.armed&&x.role==='user'))chat.seen.push(x.id);
 if(chat.draft){
  const i=messages.findIndex(x=>x.id===chat.draft.userId);
  const nextUser=i<0?-1:messages.findIndex((x,j)=>j>i&&x.role==='user');
  const answer=i<0?null:messages.slice(i+1,nextUser<0?undefined:nextUser).find(x=>x.role==='assistant');
  if(answer){const d=chat.draft;const changed=d.response!==answer.text||d.assistantId!==answer.id;d.response=answer.text;d.assistantId=answer.id;d.responseTruncated=!!answer.truncated;d.sawStreaming ||= !!m.streaming;if(changed||m.streaming||!m.ready)d.stableSince=null;if(answer.text&&!m.streaming&&m.ready){if(!d.stableSince)d.stableSince=at;else if(Date.parse(at)-Date.parse(d.stableSince)>=5000){d.complete=true;d.completedAt=at;d.completionMethod='stable_ready';finalizeChat(s,chat)}}else if(answer.text&&d.sawStreaming&&!m.streaming&&m.ready!==false){d.complete=true;d.completedAt=at;d.completionMethod='stream_end';finalizeChat(s,chat)}}
 }
}
async function close(s){if(!s.closing){await endPage(s);s.paused=false;for(const [id,chat] of Object.entries(s.chats)){if(chat.draft||chat.armed){try{const snapshot=await chrome.tabs.sendMessage(Number(id),{channel:'capture-command',type:'chat-snapshot'});if(!snapshot.excluded)processChat(s,Number(id),snapshot,now())}catch{}}finalizeChat(s,s.chats[id]);}s.closing=true;await write(s);}await api(s,'sessions/'+s.session.id+'/closing','POST');for(let i=0;i<100&&s.queue.length;i++){await flush(s);await write(s);if(s.lastError)throw Error(s.lastError)}if(s.queue.length)throw Error('전송하지 못한 이벤트가 남아 있습니다.');const r=await api(s,'sessions/'+s.session.id+'/close','POST',{event_ids:s.ids,last_seq:s.seq});if(!r.ok)throw Error('서버 수신 목록이 일치하지 않습니다.');s.session=null;s.appUrl=null;s.queue=[];s.ids=[];s.seq=0;s.openPage=null;s.chats={};s.closing=false;await write(s);return r}
async function command(action,payload,senderUrl){return serial(async()=>{let s=await read();if(action==='status'){await write(s);return {deviceId:s.deviceId,session:s.session,paused:s.paused,closing:!!s.closing,pending:s.queue.length,recorded:s.seq,blocked:s.blocked,error:s.lastError,activePage:await inspectActivePage(s),diagnostics:s.diagnostics||{}};}if(action==='start'){if(s.session)throw Error('이미 시작한 세션이 있습니다.');s.session=payload.session;s.appUrl=APP_URLS.find(url=>senderUrl?.startsWith(url))||null;s.ids=[];s.seq=0;s.queue=[];s.paused=false;s.closing=false;s.lastError=null;s.chats={};s.diagnostics={};await switchPage(s)}else if(action==='stop'){if(!s.session)throw Error('진행 중인 세션이 없습니다.');return close(s)}else if(action==='pause'){await endPage(s);for(const chat of Object.values(s.chats))finalizeChat(s,chat);s.chats={};s.paused=true}else if(action==='resume'){s.paused=false;s.chats={};await switchPage(s)}else if(action==='block'){if(!/^[a-z0-9.-]+$/.test(payload.host))throw Error('도메인을 확인하세요.');s.blocked=[...new Set([...s.blocked,payload.host])];if(s.openPage&&blocked(s,s.openPage.url))s.openPage=null}else if(action==='sync'){await flush(s)}await write(s);return {ok:true,deviceId:s.deviceId,session:s.session,pending:s.queue.length}})}
chrome.runtime.onMessage.addListener((m,sender,respond)=>{
 if(m.channel==='prm-control'){
  const trusted=sender.id===chrome.runtime.id && (sender.url?.startsWith('chrome-extension://'+chrome.runtime.id+'/') || APP_URLS.some(url=>sender.url?.startsWith(url)));
  if(!trusted){respond({error:'허용되지 않은 출처입니다.'});return}
  command(m.action,m.payload||{},sender.url).then(respond).catch(e=>respond({error:e.message}));return true;
 }
 if(m.channel==='capture'&&sender.tab?.id){const at=now();serial(async()=>{const s=await read();if(!s.session||s.paused||s.closing||blocked(s,sender.tab.url))return;s.diagnostics ||= {};s.diagnostics[m.type]=(s.diagnostics[m.type]||0)+1;if(m.type==='chat')s.diagnostics.chat_message_count=Array.isArray(m.messages)?m.messages.length:0;if(m.type==='ready'&&!s.openPage){await switchPage(s,undefined,at)}if(m.type==='search'){s.searchRecent={tabId:sender.tab.id,query:m.query,at:Date.now()};append(s,'search',at,at,'google',{url:m.url,tab_id:sender.tab.id},{query:m.query},{engine:'google',detection:m.detection||'submit'});}if((m.type==='pagehide'||(m.type==='visibility'&&m.visible===false))&&s.openPage?.tabId===sender.tab.id&&m.snapshot?.url===safeUrl(s.openPage.url)){s.openPage.snapshot=m.snapshot;await endPage(s,at);}if(m.type==='visibility'&&m.visible===true&&!s.openPage)await switchPage(s,undefined,at);if(m.type==='chat'){
 processChat(s,sender.tab.id,m,at);
}if(m.type==='chat-submit'){
 const key=String(sender.tab.id);let chat=s.chats[key];
 if(!chat || chat.url!==m.url || (m.documentId && chat.documentId!==m.documentId)){if(chat)finalizeChat(s,chat);chat=s.chats[key]={url:m.url,documentId:m.documentId,seen:Array.isArray(m.seen)?m.seen:[],draft:null,armed:false};}
 if(!chat.armed || chat.expectedPrompt!==m.prompt){chat.submittedAt=at;}chat.armed=true;chat.expectedPrompt=typeof m.prompt==='string'?m.prompt:null;chat.promptTruncated=!!m.truncated;
}if(m.type==='copy'||m.type==='highlight')append(s,'copy_highlight',at,at,'web',{url:m.url,tab_id:sender.tab.id},{text:m.text},{action:m.type,source_page_url:m.url,location:'unavailable'},'partial');await write(s);try{await flush(s)}catch(e){s.lastError=e.message}await write(s)}).catch(()=>{});}
});
chrome.tabs.onActivated.addListener(info=>{
 const at=now(),tabPromise=chrome.tabs.get(info.tabId).catch(()=>null),windowPromise=chrome.windows.get(info.windowId).catch(()=>null);
 serial(async()=>{const [tab,win]=await Promise.all([tabPromise,windowPromise]);if(!win?.focused)return;const s=await read();await switchPage(s,tab,at);await write(s)}).catch(()=>{});
});
chrome.windows.onFocusChanged.addListener(windowId=>{
 const at=now(),tabsPromise=windowId===chrome.windows.WINDOW_ID_NONE?Promise.resolve([]):chrome.tabs.query({active:true,windowId}).catch(()=>[]);
 serial(async()=>{const [tab]=await tabsPromise;const s=await read();await switchPage(s,tab||null,at);await write(s)}).catch(()=>{});
});
chrome.webNavigation.onCommitted.addListener(d=>{if(d.frameId!==0)return;const at=now(),tabPromise=chrome.tabs.get(d.tabId).catch(()=>null);serial(async()=>{const s=await read();try{const u=new URL(d.url),q=u.searchParams.get('q');if(s.session&&!s.paused&&!s.closing&&u.hostname==='www.google.com'&&u.pathname==='/search'&&q&&!(s.searchRecent?.tabId===d.tabId&&s.searchRecent.query===q&&Date.now()-s.searchRecent.at<5000)){append(s,'search',at,at,'google',{url:safeUrl(d.url),tab_id:d.tabId},{query:q.slice(0,2000)},{engine:'google',detection:'navigation'},'partial');s.searchRecent={tabId:d.tabId,query:q,at:Date.now()}}}catch{};if(s.openPage?.tabId===d.tabId&&safeUrl(s.openPage.url)!==safeUrl(d.url)){const tab=await tabPromise;await endPage(s,at);await switchPage(s,tab&&safeUrl(tab.url)===safeUrl(d.url)?tab:null,at)}await write(s)}).catch(()=>{})});
chrome.webNavigation.onHistoryStateUpdated.addListener(d=>{if(d.frameId!==0)return;const at=now(),tabPromise=chrome.tabs.get(d.tabId).catch(()=>null);serial(async()=>{const s=await read();if(s.openPage?.tabId===d.tabId&&safeUrl(s.openPage.url)!==safeUrl(d.url)){const tab=await tabPromise;await endPage(s,at);await switchPage(s,tab&&safeUrl(tab.url)===safeUrl(d.url)?tab:null,at);await write(s)}}).catch(()=>{})});
chrome.tabs.onRemoved.addListener(id=>serial(async()=>{const s=await read();if(s.openPage?.tabId===id)await endPage(s);const chat=s.chats[String(id)];if(chat){finalizeChat(s,chat);delete s.chats[String(id)]}await write(s)}).catch(()=>{}));
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='sync')serial(async()=>{const s=await read();try{await flush(s)}catch(e){s.lastError=e.message}await write(s)}).catch(()=>{})});
chrome.runtime.onInstalled.addListener(()=>{chrome.alarms.create('sync',{periodInMinutes:0.5});chrome.contextMenus.create({id:'prm-highlight',title:'PRM에 선택 영역 기록',contexts:['selection'],documentUrlPatterns:['https://*/*']})});
chrome.contextMenus.onClicked.addListener((info,tab)=>{
 // The current content script runs only in the top frame. Never pass a
 // selection from an editable element or a child frame to that script.
 if(info.menuItemId!=='prm-highlight'||!tab?.id||info.editable!==false||info.frameUrl||(info.frameId!=null&&info.frameId!==0))return;
 chrome.tabs.sendMessage(tab.id,{channel:'capture-command',type:'selection',selectionText:info.selectionText||''},{frameId:0}).catch(()=>{});
});
