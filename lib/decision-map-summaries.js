import {inputHash, structuredCall} from './analysis.js';

const BATCH_SIZE = 12;
const MAX_LABEL_LENGTH = 24;
const MAX_CACHE_SIZE = 1000;
const cache = new Map();
const pending = new Map();
const schema = {
 type:'object', additionalProperties:false, required:['labels'],
 properties:{labels:{type:'array', items:{
  type:'object', additionalProperties:false, required:['index','label'],
  properties:{index:{type:'integer'},label:{type:'string'}}
 }}}
};
const instructions = `Write one Korean flowchart label per entry, using its index. Use a short phrase of at most 24 characters including spaces. Keep the key subject and action or question. Preserve uncertainty, negation and the distinction between a question, hypothesis and decision. Use topic only to clarify what the entry already says. Add no facts or relationships. Omit type prefixes, quotation marks, markdown and line breaks.`;

function validLabels(result, count) {
 if (!Array.isArray(result?.labels) || result.labels.length !== count) throw Error('지도 요약 항목이 누락됐어요.');
 const labels = new Map();
 for (const {index, label} of result.labels) {
  const text = typeof label === 'string' ? label.trim() : '';
  if (!Number.isInteger(index) || index < 1 || index > count || labels.has(index) ||
      !text || [...text].length > MAX_LABEL_LENGTH || /[\r\n]/.test(text)) {
   throw Error('지도에 표시할 짧은 요약을 받지 못했어요.');
  }
  labels.set(index, text);
 }
 return labels;
}

export async function summarizeDecisionMap({projectId, map, objective, model, call = structuredCall}) {
 const entries = map.groups.flatMap(group => group.nodes.map(({id, type, text, topic}) => ({id, type, text, topic})));
 if (objective?.trim()) entries.unshift({id:'objective', type:'objective', text:objective});
 const keys = entries.map(entry => inputHash([projectId, model, entry]));
 const requestKey = inputHash(keys);
 if (pending.has(requestKey)) return pending.get(requestKey);

 const task = (async () => {
  const labels = new Map();
  const uncached = entries.flatMap(({id, ...entry}, index) => {
   const key = keys[index];
   if (!cache.has(key)) return [{id, key, entry}];
   labels.set(id, cache.get(key));
   return [];
  });
  let incomplete = false;
  for (let offset = 0; offset < uncached.length; offset += BATCH_SIZE) {
   const batch = uncached.slice(offset, offset + BATCH_SIZE);
   try {
    const {result} = await call({
     stage:'decision_map_labels', model, schema, instructions,
     inputData:batch.map(({entry}, index) => ({index:index + 1, ...entry}))
    });
    for (const [index, label] of validLabels(result, batch.length)) {
     const {id, key} = batch[index - 1];
     labels.set(id, label);
     cache.set(key, label);
     if (cache.size > MAX_CACHE_SIZE) cache.delete(cache.keys().next().value);
    }
   } catch {
    incomplete = true;
    break;
   }
  }
  return {labels:Object.fromEntries(labels), incomplete};
 })();
 pending.set(requestKey, task);
 try {
  return await task;
 } finally {
  pending.delete(requestKey);
 }
}
