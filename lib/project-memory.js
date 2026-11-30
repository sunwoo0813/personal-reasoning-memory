import {checkDatabaseError as check} from './db.js';
import {isSummaryUnavailable} from './summary-worker.js';

const runFields = 'id,episodes(sequence,title,goal,reasoning_objects(id,type,speaker,text,object_evidence_links(id,field,quote)))';
const missingAnalysis = error => ['PGRST205', 'PGRST200', '42P01'].includes(error?.code);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function reasoningItems(run, sessionId) {
 return [...(run.episodes || [])].sort((a, b) => a.sequence - b.sequence).flatMap(episode =>
  [...(episode.reasoning_objects || [])].sort((a, b) => a.id.localeCompare(b.id)).flatMap(object => {
   const evidence = [...(object.object_evidence_links || [])].sort((a, b) => a.id.localeCompare(b.id)).find(link => link.field === 'question');
   if (object.speaker !== 'user' || !evidence) return [];
   return [{text: object.text, type: object.type, topic: episode.title, goal: episode.goal, quote: evidence.quote, source: {sessionId, runId: run.id, objectId: object.id, evidenceId: evidence.id}}];
  })
 );
}

function recapItem(entries, items, types) {
 for (const entry of entries || []) {
  const item = items.find(item => types.includes(item.type) && entry.object_ids?.includes(item.source.objectId));
  if (item && entry.text?.trim()) return {...item, text: entry.text};
 }
 return null;
}

function distinct(items) {
 const seen = new Set();
 return items.filter(item => {
  if (seen.has(item.source.objectId)) return false;
  seen.add(item.source.objectId);
  return true;
 });
}

export function memorySession(session, run, job) {
 const items = reasoningItems(run, session.id);
 const recap = job?.status === 'complete' ? job.result : null;
 const decisions = distinct([...(recap?.decisions || []).map(entry => recapItem([entry], items, ['decision'])).filter(Boolean),
  ...items.filter(item => item.type === 'decision')]);
 const decision = decisions[0] ?? null;
 const question = recapItem(recap?.open_questions, items, ['question', 'open_question']);
 return {
  sessionId: session.id,
  startedAt: session.started_at,
  decision,
  decisions,
  question,
  summaryStatus: job?.status ?? null,
  judgment: decision ?? items.find(item => item.type === 'hypothesis') ?? null,
  relatedItems: items.filter(item => ['decision', 'hypothesis', 'insight', 'contradiction', 'open_question'].includes(item.type))
 };
}

const ignoredTerms = new Set(['확인', '조사', '설계', '사용', '여부', '방법', '관련', '정리', '결정', '질문', '첫', '버전', '정도', '얼마나', '현재', '있을', '대한', '위한', 'the', 'and', 'for', 'with']);
function terms(...texts) {
 return new Set(texts.filter(Boolean).join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u)
  .map(term => term.replace(/(?:에서는|으로는|에서|으로|까지|보다|이나|이라|에|은|는|이|가|을|를|의|와|과|로)$/u, suffix =>
   /^[가-힣]+$/u.test(term) && term.length - suffix.length >= 2 ? '' : suffix))
  .filter(term => term.length >= 2 && !ignoredTerms.has(term)));
}

function relatedRecords(question, older) {
 if (!question) return [];
 const direct = terms(question.text, question.quote);
 const context = terms(question.topic, question.goal);
 return older.flatMap(memory => memory.relatedItems.map(item => {
  const words = terms(item.text, item.quote, item.topic);
  const exact = [...direct].filter(word => words.has(word));
  const topical = [...context].filter(word => words.has(word) && !direct.has(word));
  return {item, startedAt: memory.startedAt, matches: [...exact, ...topical].slice(0, 3),
   score: exact.length * 2 + topical.length};
 }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, 1))
  .sort((a, b) => b.score - a.score).slice(0, 2)
  .map(({item, startedAt, matches}) => ({item, startedAt, matches}));
}

export async function loadProjectMemory(db, projectId) {
 const sessions = await db.from('sessions').select('id,started_at').eq('project_id', projectId)
  .eq('recording_status', 'closed').eq('sync_status', 'synced').order('started_at', {ascending: false})
  .order('id').limit(5);
 check(sessions.error);
 const runs = await Promise.all(sessions.data.map(async session => {
  const {data, error} = await db.from('analysis_runs').select(runFields).eq('session_id', session.id)
   .eq('status', 'complete').order('created_at', {ascending: false}).order('id').limit(1).maybeSingle();
  if (missingAnalysis(error)) return null;
  check(error);
  return data ? {session, run: data} : null;
 }));
 const completed = runs.filter(Boolean);
 if (!completed.length) return {latest: null, history: [], decisions: [], related: []};
 const summaries = await db.from('analysis_summary_jobs').select('run_id,status,result')
  .in('run_id', completed.map(({run}) => run.id));
 if (!isSummaryUnavailable(summaries.error)) check(summaries.error);
 const memories = completed.map(({session, run}) =>
  memorySession(session, run, summaries.data?.find(job => job.run_id === run.id)));
 const [latest, ...older] = memories;
 const seen = new Set();
 const decisions = memories.flatMap(memory => memory.decisions.map(item => ({...item, startedAt: memory.startedAt})))
  .filter(item => {
   const key = item.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
   if (seen.has(key)) return false;
   seen.add(key);
   return true;
  }).slice(0, 4);
 const history = memories.filter(memory => memory.judgment).slice(0, 5).reverse()
  .map(({sessionId, startedAt, judgment}) => ({sessionId, startedAt, judgment}));
 return {
  latest: {sessionId: latest.sessionId, startedAt: latest.startedAt, question: latest.question, summaryStatus: latest.summaryStatus},
  decisions,
  history,
  related: relatedRecords(latest.question, older)
 };
}

export async function resolveContinuation(db, projectId, source) {
 const unavailable = () => Object.assign(Error('이전 질문을 확인할 수 없어요. 프로젝트 메모리를 다시 불러와 주세요.'), {code: 'continuation_unavailable'});
 if (!source || ![source.sessionId, source.runId, source.objectId].every(value => typeof value === 'string' && uuid.test(value))) throw unavailable();
 const session = await db.from('sessions').select('id').eq('id', source.sessionId).eq('project_id', projectId)
  .eq('recording_status', 'closed').eq('sync_status', 'synced').maybeSingle();
 check(session.error);
 if (!session.data) throw unavailable();
 const run = await db.from('analysis_runs').select(runFields).eq('id', source.runId)
  .eq('session_id', session.data.id).eq('status', 'complete').maybeSingle();
 check(run.error);
 if (!run.data) throw unavailable();
 const summary = await db.from('analysis_summary_jobs').select('status,result')
  .eq('run_id', run.data.id).maybeSingle();
 if (isSummaryUnavailable(summary.error)) throw unavailable();
 check(summary.error);
 const items = reasoningItems(run.data, session.data.id).filter(item => item.source.objectId === source.objectId);
 const question = summary.data?.status === 'complete'
  ? recapItem(summary.data.result?.open_questions, items, ['question', 'open_question']) : null;
 if (!question) throw unavailable();
 return {text: question.text, source: question.source};
}
