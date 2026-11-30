import {randomUUID} from 'node:crypto';
import {database} from '../lib/db.js';
import {REASONING_VERSION} from '../lib/reasoning-policy.js';
import {createAnalysisWorkflow} from '../lib/analysis-workflow.js';

try{process.loadEnvFile('.env.local')}catch(error){if(error.code!=='ENOENT')throw error}
// Keep the evaluated v2 policy opt-in until semantic false positives improve.
const reasoningVersion=process.env.PRM_REASONING_POLICY||'reasoning-v1';
if(!['reasoning-v1',REASONING_VERSION].includes(reasoningVersion))throw Error('지원하지 않는 PRM_REASONING_POLICY입니다. reasoning-v1 또는 reasoning-v2를 사용하세요.');
const maxConcurrency=Number(process.env.PRM_EPISODE_CONCURRENCY??3);
if(!Number.isInteger(maxConcurrency)||maxConcurrency<1||maxConcurrency>8)throw Error('PRM_EPISODE_CONCURRENCY는 1~8 사이여야 합니다.');
if(!process.env.OPENAI_API_KEY)throw Error('OPENAI_API_KEY를 .env.local에 설정하세요.');

const graph=createAnalysisWorkflow(database(),randomUUID(),{reasoningVersion,maxConcurrency});
const once=process.argv.includes('--once');
let stopped=false;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{stopped=true});
console.log(`PRM analysis worker ready (Episode concurrency: ${maxConcurrency}).`);
while(!stopped){
 const stages=await graph.invoke({});
 if(once||stopped)break;
 if(!Object.values(stages).some(Boolean))await new Promise(resolve=>setTimeout(resolve,2000));
}
