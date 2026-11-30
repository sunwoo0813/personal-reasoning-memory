import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeDecisionMap} from '../lib/decision-map-summaries.js';

const node = {id:'node', type:'decision', text:'처리 상태에 따라 사용자에게 다른 안내 메시지를 보여 주기로 결정했다.', topic:'진행 상태'};
const map = {groups:[{nodes:[node]}]};

test('decision map labels match their entries and are cached only for the same content and model', async () => {
 const calls = [];
 const call = async ({stage, inputData}) => {
  assert.equal(stage, 'decision_map_labels');
  calls.push(inputData);
  return {result:{labels:[{index:2,label:'상태별 안내 표시'},{index:1,label:'기록 검토 개선'}]}};
 };
 const options = {projectId:'summary-test', map, objective:'기록 검토를 쉽게 만들기', model:'test-model', call};
 const expected = {labels:{objective:'기록 검토 개선',node:'상태별 안내 표시'},incomplete:false};
 assert.deepEqual(await Promise.all([summarizeDecisionMap(options),summarizeDecisionMap(options)]),[expected,expected]);
 assert.deepEqual(await summarizeDecisionMap(options),expected);
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0][1],{index:2,type:node.type,text:node.text,topic:node.topic});
 const changed = {...node,text:'안내 메시지를 완료된 상태에만 표시하기로 결정했다.'};
 const changedCall = async ({inputData}) => {
  assert.deepEqual(inputData.map(entry=>entry.text),[changed.text]);
  return {result:{labels:[{index:1,label:'완료 시에만 안내'}]}};
 };
 assert.deepEqual((await summarizeDecisionMap({...options,map:{groups:[{nodes:[changed]}]},call:changedCall})).labels,
  {objective:'기록 검토 개선',node:'완료 시에만 안내'});
 assert.deepEqual(await summarizeDecisionMap({...options,model:'different-model'}),expected);
 assert.equal(calls.length,2);
 assert.equal(node.text,map.groups[0].nodes[0].text);
});

test('invalid AI labels do not replace map content or prevent retry', async () => {
 const options = {projectId:'summary-retry',map,model:'test-model'};
 for (const label of ['줄바꿈\n입력','가'.repeat(25)]) {
  assert.deepEqual(await summarizeDecisionMap({...options,call:async()=>({result:{labels:[{index:1,label}]}})}),
   {labels:{},incomplete:true});
 }
 assert.deepEqual(await summarizeDecisionMap({...options,call:async()=>({result:{labels:[{index:1,label:'상태별 안내 표시'}]}})}),
  {labels:{node:'상태별 안내 표시'},incomplete:false});
});
