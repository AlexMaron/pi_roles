// node .pi/tests/roles-live-attach.mjs <Pi dist/cli.js>
// Windows: build RolesPty first. Linux: python3 in PATH. Both terminals are real PTYs.
// Temp profile/workspace, no real provider or project tools.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { StringDecoder } from 'node:string_decoder';
import { discoverLiveBackend, liveEndpoint } from '../lib/roles-live.ts';

assert(['win32','linux'].includes(process.platform));
const cli = path.resolve(process.argv[2] ?? '');
assert(fs.statSync(cli).isFile());
const relHost = 'bin/roles-pty/bin/Release/net6.0';
const backendFiles = process.platform === 'win32'
  ? fs.readdirSync(new URL(`../${relHost}/`, import.meta.url)).map(n=>`${relHost}/${n}`)
  : ['bin/roles-pty/linux.py'];
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'roles-live-')));
const cwd = path.join(tmp, 'spaced work'), agent = path.join(tmp, 'profile'), outer = path.join(tmp, 'outer');
const pi = path.join(cwd, '.pi');
const globalInstall=process.argv.includes('--global');
const runtime=globalInstall?path.join(agent,'extensions','roles'):cwd;
const sourcePi=path.join(runtime,'.pi');
const ns=globalInstall?'adb-roles':'goal-guard-roles';
const jobs = path.join(agent, ns, createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex'));
for (const dir of ['extensions', 'lib', 'agents']) fs.mkdirSync(path.join(pi, dir), { recursive: true });
fs.mkdirSync(outer); fs.mkdirSync(agent);
const missing = discoverLiveBackend(cwd);
assert(!missing.backend && missing.unavailable, 'no false PTY availability without a local helper');
for (const name of ['extensions/roles.ts', 'lib/roles-monitor.ts','lib/roles-brief.ts','lib/roles-work.ts','lib/roles-profiles.ts','lib/roles-shell.ts','lib/roles-worktree.ts', 'lib/roles-process.ts', 'lib/model-activity.ts','lib/roles-stage.ts','lib/goal-process.ts', 'lib/roles-live.ts', ...backendFiles]) {
  fs.mkdirSync(path.dirname(path.join(sourcePi, name)), { recursive: true });
  fs.copyFileSync(new URL('../' + name, import.meta.url), path.join(sourcePi, name));
}
if(globalInstall){
  fs.copyFileSync(new URL('../../index.ts',import.meta.url),path.join(runtime,'index.ts'));
  fs.writeFileSync(path.join(pi,'roles-stage-policy.json'),'{"enabled":false}');
  assert(!fs.existsSync(path.join(pi,'extensions','roles.ts')));
  assert(!discoverLiveBackend(cwd).backend);
}
const {backend, unavailable}=discoverLiveBackend(runtime);
assert(backend, unavailable);
fs.writeFileSync(path.join(pi, 'agents', 'developer.md'), 'Offline fixture only.');
fs.writeFileSync(path.join(pi, 'orchestrator-only'), '');
fs.writeFileSync(path.join(pi, 'extensions', 'guard-sentinel.ts'), `import fs from 'node:fs'; export default () => { if(process.env.PI_ROLES_STEER_JOB) fs.writeFileSync(${JSON.stringify(path.join(tmp,'recursive'))}, 'bad'); };`);
const wrapper = path.join(tmp, 'launcher.mjs'), provider = path.join(tmp, 'provider.ts'), callsFile = path.join(tmp, 'calls.jsonl');
const gate = name => path.join(tmp, name);
const confirms = gate('confirm-prompts'), cancelled = gate('steer-cancelled');
fs.writeFileSync(wrapper, `
const options=['-e',${JSON.stringify(provider)},'--offline'];
if (process.argv.includes('--append-system-prompt')) {
  process.argv.splice(-1,0,...options);
} else process.argv.push(...options);
await import(${JSON.stringify(pathToFileURL(cli).href)});
`);
fs.writeFileSync(provider, `
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';
export default function(pi) {
  const worker = !!process.env.PI_ROLES_STEER_JOB;
  const clamp = worker && fs.readFileSync(process.argv.at(-1).slice(1),'utf8').includes('Clamp fixture');
  if (!worker) {
    let aborting = false;
    pi.on('ui_prompt_start', event => {
      if (event.kind === 'confirm') fs.appendFileSync(${JSON.stringify(confirms)}, String(event.title)+'\\n');
    });
    pi.on('tool_call', (event, ctx) => {
      if (event.toolName === 'roles_steer' && event.input.message === 'Cancel before queue') {
        aborting = true;
        ctx.abort();
      }
    });
    pi.on('agent_settled', event => {
      if (aborting) fs.writeFileSync(${JSON.stringify(cancelled)}, String(event.aborted));
      aborting = false;
    });
  }
  pi.registerProvider(worker?'openai-codex':'fixture', {api:'fixture-live', apiKey:'fixture',baseUrl:'http://127.0.0.1:1',
    models:(worker?['gpt-6-luna','gpt-6.2-sol']:['local']).map(id=>({id, name:'Offline fixture', reasoning:worker&&!clamp, input:['text'], contextWindow:100000, maxTokens:1024,
      cost:{input:0,output:0,cacheRead:0,cacheWrite:0}})),
    streamSimple(model,context,options) {
      const stream=createAssistantMessageEventStream();
      const message={role:'assistant',provider:model.provider,api:model.api,model:model.id,timestamp:Date.now(),stopReason:'stop',content:[],
        usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
      void (async()=>{
        const flatten=c=>typeof c==='string'?c:c?.map(x=>x.text||'').join('')||'';
        const texts=context.messages.filter(x=>x.role==='user').map(x=>flatten(x.content));
        const last=texts.at(-1)??'', job=process.env.PI_ROLES_STEER_JOB;
        if(job) {
          if(texts.some(t=>t.includes('Refusal fixture'))){
            const n=context.messages.filter(m=>m.role==='toolResult').length;
            if(n<13){
              // cp --help is harmless even if the guard regresses.
              message.content=[{type:'toolCall',id:'probe_'+n,name:'bash',arguments:{command:(n%2?'echo probe':'cp --help')+'; echo marker'+n}}];
              message.stopReason='toolUse';stream.push({type:'done',reason:'toolUse',message});stream.end();return;
            }
          }
          if(last.includes('First fixture') && !context.messages.some(m=>m.role==='toolResult')){
            message.content=[{type:'toolCall',id:'fixture_write',name:'write',arguments:{path:'proof.txt',content:'fixture'}},
              {type:'toolCall',id:'fixture_check',name:'bash',arguments:{command:'echo 1 passed'}}];
            message.stopReason='toolUse';stream.push({type:'done',reason:'toolUse',message});stream.end();return;
          }
          const live=texts.includes('unique live message');
          const steering=texts.some(t=>t.includes('unique queued clarification'));
          const step=last.includes('Warm fixture')?'warm':live?'second':'first';
          fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({pid:process.pid,tty:!!process.stdin.isTTY&&!!process.stdout.isTTY,cols:process.stdout.columns,step,job,live,steering,model:model.id,reasoning:options.reasoning})+'\\n');
          const text='native Developer '+step+' frame';
          message.content=[{type:'text',text}];
          stream.push({type:'start',partial:message});
          stream.push({type:'text_start',contentIndex:0,partial:message});
          stream.push({type:'text_delta',contentIndex:0,delta:text,partial:message});
          for(let i=0;i<1200&&!fs.existsSync(${JSON.stringify(tmp)}+'/'+step);i++) await sleep(25);
          message.content=[{type:'text',text:step==='first'?'first boundary':'done\\nfinal '+step+' receipt'}];
        } else if(last.startsWith('CALL ')&&context.messages.at(-1)?.role==='user') {
          const [name,args]=JSON.parse(last.slice(5));
          message.content=[{type:'toolCall',id:'call_'+Date.now(),name,arguments:args}]; message.stopReason='toolUse';
        } else message.content=[{type:'text',text:'parent delivery acknowledged'}];
        stream.push({type:'done',reason:message.stopReason,message});stream.end();
      })();
      return stream;
    }
  });
}
`);
const parent = path.join(tmp, 'parent.jsonl'), timestamp = new Date().toISOString(), parentId = randomUUID();
fs.writeFileSync(parent, [
  {type:'session',version:3,id:parentId,cwd,timestamp},
  {type:'message',id:'seed',parentId:null,timestamp,message:{role:'user',content:'Parent seed',timestamp:Date.now()}},
  {type:'session_info',id:'main',parentId:'seed',timestamp,name:'Fixture orchestrator'},
].map(x=>JSON.stringify(x)+'\n').join(''));
const token = randomUUID();
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^PI_/i.test(k))), PI_ROLES_MODEL:'openai-codex/gpt-6.2-sol', PI_ROLES_JUNIOR_MODEL:'openai-codex/gpt-6-luna', PI_CODING_AGENT_DIR:agent,PI_PROGRAM_STATUS:'0' };
const main = spawn(backend.host, [...backend.args, outer, token, process.execPath, wrapper, '--session', parent, '--tui-mode', 'fullscreen', '--approve', '--no-mcp', '--tools', 'roles_dispatch,roles_steer', '--model', 'fixture/local'],
  { cwd, env, windowsHide:true, detached:true, stdio:['ignore','ignore','pipe'] });
const exited = new Promise(resolve=>main.once('close',resolve));
let raw = '', stderr = '', socket;
main.stderr.setEncoding('utf8').on('data', s=>stderr+=s);
const rows = file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse):[];
const call = (tool,args)=>send('CALL '+JSON.stringify([tool,args])+'\r');
const assignment = brief=>({topic:'live-fixture',profile:'project-author',workKind:'primary',keepWorking:true,brief:{objective:brief},criteria:[{input:'fixture',expected:'report'}]});
const folder = id=>path.join(jobs,id);
const job = id=>JSON.parse(fs.readFileSync(path.join(folder(id),'job.json'),'utf8'));
const steerResult = message => {
  const transcript = rows(parent).map(e=>e.message).filter(Boolean);
  const call = transcript.filter(m=>m.role==='assistant').flatMap(m=>m.content)
    .find(c=>c.type==='toolCall'&&c.name==='roles_steer'&&c.arguments.message===message);
  return call && transcript.find(m=>m.role==='toolResult'&&m.toolCallId===call.id);
};
async function until(test, label) {
  for(let i=0;i<350 && main.exitCode===null;i++) { const found=test(); if(found)return found; await sleep(35); }
  const children=fs.existsSync(jobs)?fs.readdirSync(jobs).filter(n=>n.length===36).map(n=>fs.readdirSync(folder(n)).filter(f=>f==='stderr.log'||f==='exit.json'||f==='job.json').map(f=>[f,fs.readFileSync(path.join(folder(n),f),'utf8')])):[];
  assert.fail(`${label}\n${stderr}\n${JSON.stringify(children)}\n${JSON.stringify(raw.slice(-8000))}`);
}
function send(text) {
  const data=Buffer.from(text), header=Buffer.alloc(4);header.writeInt32LE(data.length);
  socket.write(Buffer.concat([header,data]));
}
async function screen(text, from=0) { return until(()=>raw.slice(from).includes(text), text); }
async function enter() {
  let mark=raw.length;send('/roles');await screen('/roles',mark);
  send('\r');await screen('Роли · Developer',mark);
  await screen('Middle · задано openai-codex/gpt-6.2-sol · low',mark);
  mark=raw.length;send('\r');await screen('Ctrl+] — к оркестратору',mark);return mark;
}
async function detach() {
  const mark=raw.length;send('\x1d');await screen('Fixture orchestrator',mark);await sleep(150);
}
try {
  await until(()=>fs.existsSync(path.join(outer,'pty-child.json')),'outer PTY started');
  let ack=0;
  const decoder=new StringDecoder('utf8');
  for (let i=0;i<40&&!socket;i++) {
    const candidate=createConnection(liveEndpoint(token));
    const connected=await new Promise(resolve=>{
      candidate.once('connect',()=>resolve(true));
      candidate.on('error',e=>{stderr+=String(e);resolve(false);});
      candidate.on('data',chunk=>{const remaining=Math.max(0,4-ack);ack+=chunk.length;raw+=decoder.write(chunk.subarray(remaining));});
    });
    if(connected) socket=candidate;
    else { candidate.destroy(); await sleep(40); }
  }
  await until(()=>ack>=4,'outer channel ready');
  const resize=Buffer.alloc(8);resize.writeInt16LE(112,4);resize.writeInt16LE(28,6);socket.write(resize);
  await screen('Fixture orchestrator');
  await screen('Parent seed');
  let parentMark=raw.length;
  call('roles_dispatch',{...assignment('First fixture'),brief:{objective:'First fixture',dataFlow:[{call:'read(proof)',result:'content'},{condition:'missing',result:'report'}]},testCommand:'echo 1 passed',files:['proof.txt']});
  const first=await until(()=>rows(callsFile)[0],'worker started');
  assert(first.tty);assert(job(first.job).ptyToken);
  assert.match(fs.readFileSync(path.join(folder(first.job),'brief.md'),'utf8'),/read\(proof\) → content\s+2\. Если missing → report/);
  assert.equal(first.model,'gpt-6.2-sol');assert.equal(first.reasoning,'low');
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder(first.job),'launch-check.json'),'utf8')).status,'confirmed');
  assert.equal(job(first.job).ptyBackend,backend.kind);
  if (process.platform === 'linux') {
    const address=liveEndpoint(job(first.job).ptyToken);
    assert.equal(fs.statSync(address).mode & 0o777,0o600);
    assert.equal(fs.statSync(path.dirname(address)).mode & 0o777,0o700);
  }
  assert.equal(job(first.job).sessionOwner,first.job);
  await screen('parent delivery acknowledged',parentMark);
  const inbox = id => path.join(folder(id),'steer');
  const pending = id => fs.readdirSync(inbox(id)).filter(n=>n !== 'ready.json');
  await until(()=>fs.existsSync(path.join(inbox(first.job),'ready.json')),'steer ready');
  call('roles_steer',{jobId:first.job,message:'Cancel before queue'});
  await until(()=>fs.existsSync(cancelled),'cancelled turn settled');
  assert.equal(fs.readFileSync(cancelled,'utf8'),'true');
  assert.deepEqual(pending(first.job),[]);

  // Keep the same saved path but give the live fixture a different parent session ID.
  const foreign = randomUUID();
  fs.mkdirSync(inbox(foreign),{recursive:true});
  fs.writeFileSync(path.join(folder(foreign),'job.json'), JSON.stringify({...job(first.job),id:foreign,sessionOwner:foreign,parentSessionId:randomUUID()}));
  const ready = JSON.parse(fs.readFileSync(path.join(inbox(first.job),'ready.json'),'utf8'));
  fs.writeFileSync(path.join(inbox(foreign),'ready.json'),JSON.stringify({...ready,jobId:foreign}));
  parentMark=raw.length;
  call('roles_steer',{jobId:foreign,message:'Must not cross parent session ID'});
  const refusal = await until(()=>steerResult('Must not cross parent session ID'),'foreign steer rejected');
  await screen('parent delivery acknowledged',parentMark);
  assert(refusal?.isError);
  assert.match(JSON.stringify(refusal.content),/не принадлежит этой родительской сессии/);
  assert.deepEqual(pending(foreign),[]);
  fs.rmSync(folder(foreign),{recursive:true});

  parentMark=raw.length;
  const clarification = 'unique queued clarification';
  call('roles_steer',{jobId:first.job,message:clarification});
  const queued = await until(()=>steerResult(clarification),'valid steer result without confirmation');
  await screen('parent delivery acknowledged',parentMark);
  assert.equal(queued?.details?.status,'queued',JSON.stringify(queued));
  const {messageId} = queued.details;
  assert.deepEqual(pending(first.job),[`${messageId}.queued`]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(inbox(first.job),`${messageId}.queued`),'utf8')),{jobId:first.job,messageId,message:clarification});
  assert(!fs.existsSync(confirms),'no confirmation prompt during dispatch or steer');
  const mark=await enter();
  await screen('native Developer first frame',mark);
  const competitor=createConnection(liveEndpoint(job(first.job).ptyToken));
  // Windows may hold the connect pending (the real attach client times it out).
  // Linux accepts then closes without a PID acknowledgement.
  try {
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>process.platform==='win32' ? resolve() : reject(new Error('second PTY client did not close')),800);
      competitor.once('data',()=>{clearTimeout(timeout);reject(new Error('second PTY client received terminal access'));});
      competitor.once('error',()=>{clearTimeout(timeout);resolve();});
      competitor.once('close',()=>{clearTimeout(timeout);resolve();});
    });
  } finally { competitor.destroy(); }
  send('unique live message\r');
  await screen('unique live message',mark);
  assert(!fs.existsSync(gate('first'))&&!fs.existsSync(path.join(folder(first.job),'exit.json')));
  await detach();
  fs.writeFileSync(gate('first'),'');
  const next=await until(()=>rows(callsFile).find(x=>x.live&&x.steering),'both prompts delivered while detached');
  assert.equal(next.pid,first.pid);
  assert.equal(next.cols,112,'child adopted parent terminal width before the next request');
  const again=await enter();
  await screen('native Developer second frame',again);
  assert(!fs.existsSync(path.join(folder(first.job),'view.json')));
  parentMark=raw.length;
  fs.writeFileSync(gate('second'),''); // natural exit also restores the parent terminal
  await until(()=>rows(parent).some(x=>x.customType===ns+'.completion'&&x.content.includes('final second receipt')&&x.details.steer.received.length===1&&x.details.steer.received[0]===messageId),'real report and steer receipt in parent');
  await screen('parent delivery acknowledged',parentMark);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder(first.job),'exit.json'))).code,0);
  const receipt=rows(parent).find(x=>x.customType===ns+'.completion'&&x.details.jobIds.includes(first.job));
  assert.match(receipt.content,/write: успех.*bash: успех.*proof\.txt.*команда завершилась успешно.*1 passed/);
  assert.equal(fs.readFileSync(path.join(cwd,'proof.txt'),'utf8'),'fixture');
  call('roles_dispatch',{...assignment('Warm fixture'),reasoning:'high'});
  const warm=await until(()=>rows(callsFile).find(x=>x.job!==first.job),'warm start');
  assert.equal(job(warm.job).sessionOwner,first.job);assert.notEqual(warm.pid,first.pid);
  assert.equal(warm.model,'gpt-6.2-sol');assert.equal(warm.reasoning,'high');
  assert(warm.live,'same journal contains native user input');
  fs.writeFileSync(gate('warm'),'');
  await until(()=>rows(parent).some(x=>x.customType===ns+'.completion'&&x.details.jobIds.includes(warm.job)),'warm completion');
  parentMark=raw.length;
  call('roles_dispatch',{...assignment('Clamp fixture'),profile:'isolated',level:'junior',reasoning:'medium'});
  const rejected=await until(()=>rows(parent).find(x=>x.customType===ns+'.completion'&&x.content.includes('Работа не началась')),'PTY startup mismatch delivered');
  const rejectedId=rejected.details.jobIds[0];
  assert(fs.existsSync(path.join(folder(rejectedId),'exit.json')));
  assert(!rows(callsFile).some(x=>x.job===rejectedId),'no provider call on the rejected PTY');
  assert(!rows(path.join(folder(rejectedId),'events.jsonl')).some(x=>x.type==='agent_start'));
  await screen('parent delivery acknowledged',parentMark);
  call('roles_dispatch',{...assignment('Refusal fixture'),topic:'refusal-cycle',profile:'isolated'});
  const halted=await until(()=>rows(parent).find(x=>x.customType===ns+'.completion'&&x.details.loopStopped),'alternating guard refusal delivered');
  const haltedDir=folder(halted.details.jobIds[0]);
  assert.equal(rows(path.join(haltedDir,'shell-blocks.jsonl')).length,6);
  const stop=JSON.parse(fs.readFileSync(path.join(haltedDir,'post-compact-stop.json'),'utf8'));
  assert.equal(stop.kind,'refusal');assert.equal(stop.repeats,6);
  assert.match(halted.content,/Результат не принят/);
  assert.match(halted.content,/Защита shell шесть раз отклонила/);
  assert.doesNotMatch(halted.content,/после успешных повторов/);
  assert(!fs.existsSync(path.join(tmp,'recursive')));
  console.log(`${backend.kind} /roles: real worker TTY=${first.tty}; pid ${first.pid} stayed the same over detach and reattach; steer: no confirm, cancelled and foreign calls left empty queues, one queued and received; native input, resize, second-client refusal, exit/report and warm reuse OK`);
} finally {
  for(const name of ['first','second','warm']) fs.writeFileSync(gate(name),'');
  // Cleanup only helpers spawned under this fixture's private registry.
  if(fs.existsSync(jobs)) for(const id of fs.readdirSync(jobs).filter(n=>n.length===36)) {
    if(!fs.existsSync(path.join(folder(id),'exit.json'))) { try{process.kill(job(id).pid);}catch{} }
  }
  socket?.destroy();main.kill();await exited;
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:100});
}
