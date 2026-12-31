// node .pi/tests/roles-steer.mjs <Pi dist/cli.js>
// Isolated RPC parent and real Pi JSON worker, both with an offline fixture provider.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const cli = path.resolve(process.argv[2] ?? '');
assert(fs.statSync(cli).isFile());
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'roles-steer-')));
const cwd = path.join(tmp, 'work'), profile = path.join(tmp, 'profile'), pi = path.join(cwd, '.pi');
const registry = path.join(profile, 'goal-guard-roles', createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex'));
for (const dir of ['extensions', 'lib', 'agents']) fs.mkdirSync(path.join(pi, dir), { recursive: true });
for (const file of ['extensions/roles.ts', 'lib/roles-monitor.ts','lib/roles-brief.ts','lib/roles-work.ts','lib/roles-profiles.ts','lib/roles-shell.ts','lib/roles-worktree.ts', 'lib/roles-process.ts', 'lib/model-activity.ts','lib/roles-stage.ts','lib/goal-process.ts', 'lib/roles-live.ts']) {
  fs.copyFileSync(new URL('../' + file, import.meta.url), path.join(pi, file));
}
fs.writeFileSync(path.join(pi, 'agents', 'developer.md'), 'Offline fixture.');
const wrapper = path.join(tmp, 'launcher.mjs'), fixture = path.join(pi, 'extensions', 'fixture.ts');
const release = path.join(tmp, 'release'), providerCalls = path.join(tmp, 'worker-calls.jsonl');
fs.writeFileSync(wrapper, `
if (process.argv.includes('--append-system-prompt')) {
  process.argv.splice(process.argv.indexOf('-e'), 0, '-e', ${JSON.stringify(fixture)}, '--offline');
}
await import(${JSON.stringify(pathToFileURL(cli).href)});
`);
fs.writeFileSync(fixture, `
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';
export default function(pi) {
  const worker=!!process.env.PI_ROLES_STEER_JOB;
  const brief=worker ? fs.readFileSync(process.argv.at(-1).slice(1),'utf8') : '';
  const clamp=brief.includes('FORCE CLAMP');
  if (brief.includes('FORCE MODEL')) pi.on('session_start', async (_,ctx) => {
    const substitute=ctx.modelRegistry.find('openai-codex','gpt-6.2-sol');
    if (substitute && await pi.setModel(substitute)) fs.writeFileSync(${JSON.stringify(path.join(tmp,'mock-substitute'))}, substitute.id);
  });
  pi.registerProvider(worker?'openai-codex':'fixture', { api:'fixture-test', apiKey:'fixture', baseUrl:'http://127.0.0.1:1',
    models:(worker?['gpt-6-luna','gpt-6.2-sol']:['local']).map(id=>({id, name:'Local', reasoning:worker && !clamp, input:['text'], contextWindow:100000, maxTokens:1024,
      cost:{input:0,output:0,cacheRead:0,cacheWrite:0}})),
    streamSimple(model, context, options) {
      const stream=createAssistantMessageEventStream();
      const message={role:'assistant', provider:model.provider, api:model.api, model:model.id, timestamp:Date.now(), stopReason:'stop', content:[],
        usage:{input:0,output:0,totalTokens:0,cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
      void (async()=>{
        const textOf=c=>typeof c==='string'?c:c?.map(x=>x.text||'').join('')||'';
        const job=process.env.PI_ROLES_STEER_JOB;
        const seen=context.messages.filter(x=>x.role==='user'&&textOf(x.content).includes('unique clarification marker')&&textOf(x.content).includes(job)).length;
        const last=context.messages.at(-1), latest=textOf(last?.content);
        if(process.env.PI_ROLES_STEER_JOB){
          fs.appendFileSync(${JSON.stringify(providerCalls)}, JSON.stringify({jobId:job, seen, model:model.id, reasoning:options.reasoning})+'\\n');
          for(let i=0;i<600 && !seen && !fs.existsSync(${JSON.stringify(release)}+'-'+job);i++)await sleep(25);
          if(brief.includes('TREE FIXTURE')&&last.role==='user'){
            message.content=[{type:'toolCall',id:'workspaceWrite',name:'write',arguments:{path:'project/value.txt',content:'worker-only'}}];message.stopReason='toolUse';
          }else message.content=[{type:'text',text:seen?'done\\nreceived clarification exactly '+seen:'initial worker boundary'}];
        } else if(latest.startsWith('CALL ')&&last.role==='user') {
          const [name,args]=JSON.parse(latest.slice(5));
          message.content=[{type:'toolCall', id:'fixture_'+Date.now(), name, arguments:args}];
          message.stopReason='toolUse';
        } else message.content=[{type:'text',text:'fixture acknowledged'}];
        stream.push({type:'done',reason:message.stopReason,message}); stream.end();
      })();
      return stream;
    }
  });
}
`);
function parent(name) {
  const id = randomUUID(), file = path.join(tmp, `${name}.jsonl`), timestamp = new Date().toISOString();
  fs.writeFileSync(file, [
    {type:'session', version:3, id, timestamp, cwd},
    {type:'message', id:'seed', parentId:null, timestamp, message:{role:'user',content:'Fixture',timestamp:Date.now()}},
  ].map(x=>JSON.stringify(x)+'\n').join(''));
  return { id, file };
}
const home = parent('home'), other = parent('other');
const child = spawn(process.execPath, [wrapper, '--mode', 'rpc', '--session', home.file, '--approve', '--offline', '--model', 'fixture/local', '--no-mcp', '--tools', 'roles_dispatch,roles_steer'],
  {cwd, env:{...process.env, PI_ROLES_STEER_JOB:'', PI_ROLES_MODEL:'openai-codex/gpt-6.2-sol', PI_ROLES_JUNIOR_MODEL:'openai-codex/gpt-6-luna', PI_CODING_AGENT_DIR:profile}, stdio:['pipe','pipe','pipe'], windowsHide:true});
const closed = new Promise(resolve => child.once('close', resolve));
let buf = '', stderr = '';
const events = [];
child.stderr.setEncoding('utf8').on('data', s => { stderr += s; });
child.stdout.setEncoding('utf8').on('data', s => {
  const lines = (buf+s).split('\n'); buf = lines.pop();
  for (const line of lines) if (line) events.push(JSON.parse(line));
});
async function until(test) {
  for(let i=0;i<200&&child.exitCode===null;i++) { const result=test(); if(result)return result; await sleep(40); }
  assert.fail(`${stderr}\n${JSON.stringify(events.slice(-8)).slice(-4000)}`);
}
async function rpc(type, fields) {
  const id=randomUUID();
  child.stdin.write(JSON.stringify({type,id,...fields})+'\n');
  const response=await until(()=>events.find(e=>e.type==='response'&&e.id===id));
  assert(response.success, JSON.stringify(response));
  return response.data;
}
async function tool(name, args) {
  const mark=events.length;
  await rpc('prompt',{message:'CALL '+JSON.stringify([name,args])});
  const end=await until(()=>events.slice(mark).find(e=>e.type==='agent_settled'));
  return events.slice(mark,events.indexOf(end)).find(e=>e.type==='tool_execution_end'&&e.toolName===name);
}
const readRows=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
const workers = [];
const middle = (jobId, seen) => ({ jobId, seen, model:'gpt-6.2-sol', reasoning:'low' });
const ungate = jobId => fs.writeFileSync(`${release}-${jobId}`, '');
try {
  const legacy = randomUUID(), old = path.join(registry, legacy);
  fs.mkdirSync(old, {recursive:true});
  fs.writeFileSync(path.join(old,'job.json'), JSON.stringify({id:legacy,parent:home.file,pid:process.pid,created:Date.now(),brief:'Legacy fixture'}));
  const unsupported = await tool('roles_steer',{jobId:legacy,message:'Unsupported'});
  assert(unsupported?.isError && /без обработчика/.test(JSON.stringify(unsupported)));
  const spec=objective=>({brief:{objective},criteria:[{input:'fixture',expected:'report'}]});
  const launched=await tool('roles_dispatch',{topic:'steer-test',profile:'project-author',...spec('Fixture first instruction')});
  assert(!launched?.isError, JSON.stringify(launched));
  const jobId=launched.result.details.jobId;
  workers.push(jobId);
  const worker=path.join(registry,jobId);
  await until(()=>fs.existsSync(path.join(worker,'steer','ready.json'))&&fs.existsSync(providerCalls));
  assert.deepEqual(readRows(providerCalls),[middle(jobId,0)]);
  assert.deepEqual(readRows(path.join(worker,'launch-check.json')),[{status:'confirmed',level:'middle',model:'openai-codex/gpt-6.2-sol',reasoning:'low'}]);
  await rpc('switch_session',{sessionPath:other.file});
  const rejected=await tool('roles_steer',{jobId,message:'Must not cross parent'});
  assert(rejected?.isError && /не принадлежит/.test(JSON.stringify(rejected)));
  await rpc('switch_session',{sessionPath:home.file});
  const queued=await tool('roles_steer',{jobId,message:'unique clarification marker'});
  assert(!queued?.isError, JSON.stringify(queued));
  const { status, messageId }=queued.result.details;
  assert.equal(status,'queued');
  assert(fs.existsSync(path.join(worker,'steer',`${messageId}.queued`)));
  const notice = id => until(() => {
    const ix = events.findIndex(e => e.type==='message_end' && e.message?.customType==='goal-guard-roles.completion' && e.message.details.jobIds.includes(id));
    return ix >= 0 && events.slice(ix).some(e => e.type==='agent_settled') && events[ix].message;
  });
  ungate(jobId);
  const receipt=await notice(jobId);
  assert.match(receipt.content,/received clarification exactly 1/);
  assert.deepEqual(receipt.details.steer,{received:[messageId],unconfirmed:[]});
  assert.deepEqual(readRows(providerCalls),[middle(jobId,0),middle(jobId,1)]);
  assert.equal(readRows(path.join(worker,'session.jsonl')).filter(e=>e.customType==='goal-guard-roles.steer.v1').length,1);
  assert(!fs.existsSync(path.join(worker,'steer','ready.json')));
  const reused = await tool('roles_dispatch', {topic:'steer-test',profile:'project-author',...spec('Fixture next assignment'),level:'junior',reasoning:'medium'});
  assert(!reused?.isError && reused.result.details.sessionOwner===jobId, JSON.stringify(reused));
  const next = reused.result.details.jobId;
  workers.push(next);
  await until(() => fs.existsSync(path.join(registry,next,'steer','ready.json')));
  const ended=await tool('roles_steer',{jobId,message:'Too late for old job; owner is now reused'});
  assert(ended?.isError && /уже завершился/.test(JSON.stringify(ended)));
  ungate(next);
  const nextReceipt=await notice(next);
  assert.equal(nextReceipt.details.steer, undefined);
  assert.deepEqual(readRows(providerCalls).slice(-1), [{jobId:next,seen:0,model:'gpt-6-luna',reasoning:'medium'}]);
  assert.match(nextReceipt.content,/Junior · задано openai-codex\/gpt-6-luna · medium · подтверждено Pi.*Codex openai-codex\/gpt-6-luna.*ответов 1/);
  assert.equal(readRows(path.join(worker,'session.jsonl')).filter(e=>e.type==='message' && e.message.role==='user').length,2);
  assert.equal(readRows(path.join(worker,'session.jsonl')).filter(e=>e.customType==='goal-guard-roles.steer.v1').length,1);
  for (const brief of ['FORCE CLAMP','FORCE MODEL']) {
    const rejected=await tool('roles_dispatch',{topic:'startup-test',profile:'isolated',...spec(brief),level:'junior',reasoning:'medium'});
    assert(!rejected?.isError, JSON.stringify(rejected));
    const mismatch=rejected.result.details.jobId, mismatchFolder=path.join(registry,mismatch);
    workers.push(mismatch);
    const mismatchReceipt=await notice(mismatch);
    assert.match(mismatchReceipt.content,/Pi не подтвердил заданную модель или reasoning.*Работа не началась/);
    assert.deepEqual(readRows(path.join(mismatchFolder,'launch-check.json')),[{status:'rejected',reason:'configuration'}]);
    assert.equal(readRows(path.join(mismatchFolder,'exit.json'))[0].code,1);
    assert(!readRows(providerCalls).some(row=>row.jobId===mismatch),'zero provider calls after startup mismatch');
    assert(!readRows(path.join(mismatchFolder,'events.jsonl')).some(row=>row.type==='agent_start'));
  }
  assert.equal(fs.readFileSync(path.join(tmp,'mock-substitute'),'utf8'),'gpt-6.2-sol');
  const {execFileSync}=await import('node:child_process');
  const repo=path.join(cwd,'project');fs.mkdirSync(repo);
  const git=(...a)=>execFileSync('git',['-C',repo,...a]);
  git('init','-q');fs.writeFileSync(path.join(repo,'value.txt'),'owner');git('add','.');git('-c','user.name=test','-c','user.email=test@localhost','commit','-qm','initial');
  fs.writeFileSync(path.join(pi,'project-safety.json'),JSON.stringify({stopDirectories:['.'],readOnlySessions:[]}));
  fs.writeFileSync(path.join(pi,'roles-worktree.json'),JSON.stringify({repo:'project'}));
  const result=await tool('roles_dispatch',{topic:'worktree',profile:'project-author',...spec('TREE FIXTURE'),testCommand:'echo verified',files:['project/value.txt']});
  assert(!result.isError,JSON.stringify(result));const d=result.result.details;workers.push(d.jobId);ungate(d.jobId);
  const output=await notice(d.jobId);assert.match(output.content,/roles_worktree review/);assert.match(output.content,/initial worker boundary/);
  assert.equal(fs.readFileSync(path.join(d.worktree,'project','value.txt'),'utf8'),'worker-only');
  assert.equal(fs.readFileSync(path.join(repo,'value.txt'),'utf8'),'owner');assert.equal(git('status','--porcelain').length,0);
  console.log('Native worker write in worktree, separate parent checkout and delivered receipt verified.');
  console.log('roles_steer: offline JSON workers, committed clarification, owner reuse and actual Sol low → Luna medium; clamped reasoning and wrong model rejected before any provider call');
} finally {
  for (const id of workers) ungate(id);
  for(let i=0;i<90&&workers.some(id=>!fs.existsSync(path.join(registry,id,'exit.json')));i++) await sleep(50);
  child.stdin.end();
  await closed;
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:100});
}
