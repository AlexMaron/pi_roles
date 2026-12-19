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
const jobs = path.join(agent, 'goal-guard-roles', createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex'));
for (const dir of ['extensions', 'lib', 'agents']) fs.mkdirSync(path.join(pi, dir), { recursive: true });
fs.mkdirSync(outer); fs.mkdirSync(agent);
const missing = discoverLiveBackend(cwd);
assert(!missing.backend && missing.unavailable, 'no false PTY availability without a local helper');
for (const name of ['extensions/roles.ts', 'lib/roles-process.ts', 'lib/goal-process.ts', 'lib/roles-live.ts', ...backendFiles]) {
  fs.mkdirSync(path.dirname(path.join(pi, name)), { recursive: true });
  fs.copyFileSync(new URL('../' + name, import.meta.url), path.join(pi, name));
}
const {backend, unavailable}=discoverLiveBackend(cwd);
assert(backend, unavailable);
fs.writeFileSync(path.join(pi, 'agents', 'developer.md'), 'Offline fixture only.');
fs.writeFileSync(path.join(pi, 'extensions', 'guard-sentinel.ts'), `import fs from 'node:fs'; export default () => { if(process.env.PI_ROLES_STEER_JOB) fs.writeFileSync(${JSON.stringify(path.join(tmp,'recursive'))}, 'bad'); };`);
const wrapper = path.join(tmp, 'launcher.mjs'), provider = path.join(tmp, 'provider.ts'), callsFile = path.join(tmp, 'calls.jsonl');
const gate = name => path.join(tmp, name);
fs.writeFileSync(wrapper, `
const options=['-e',${JSON.stringify(provider)},'--offline'];
if (process.argv.includes('--append-system-prompt')) {
  if(process.argv[process.argv.indexOf('--model')+1]!=='fixture/local')throw new Error('worker did not use the configured model');
  process.argv.splice(-1,0,...options);
} else process.argv.push(...options);
await import(${JSON.stringify(pathToFileURL(cli).href)});
`);
fs.writeFileSync(provider, `
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';
export default function(pi) {
  pi.registerProvider('fixture', {api:'fixture-live', apiKey:'fixture',baseUrl:'http://127.0.0.1:1',
    models:[{id:'local', name:'Offline fixture', reasoning:false, input:['text'], contextWindow:100000, maxTokens:1024,
      cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}],
    streamSimple(model,context) {
      const stream=createAssistantMessageEventStream();
      const message={role:'assistant',provider:model.provider,api:model.api,model:model.id,timestamp:Date.now(),stopReason:'stop',content:[],
        usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
      void (async()=>{
        const flatten=c=>typeof c==='string'?c:c?.map(x=>x.text||'').join('')||'';
        const texts=context.messages.filter(x=>x.role==='user').map(x=>flatten(x.content));
        const last=texts.at(-1)??'', job=process.env.PI_ROLES_STEER_JOB;
        if(job) {
          const live=texts.includes('unique live message');
          const steering=texts.some(t=>t.includes('unique queued clarification'));
          const step=last.includes('Warm fixture')?'warm':live?'second':'first';
          fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({pid:process.pid,tty:!!process.stdin.isTTY&&!!process.stdout.isTTY,cols:process.stdout.columns,step,job,live,steering})+'\\n');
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
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^PI_/i.test(k))), PI_CODING_AGENT_DIR:agent,PI_PROGRAM_STATUS:'0',PI_ROLES_MODEL:'fixture/local' };
const main = spawn(backend.host, [...backend.args, outer, token, process.execPath, wrapper, '--session', parent, '--tui-mode', 'fullscreen', '--approve', '--no-mcp', '--tools', 'roles_dispatch,roles_steer', '--model', 'fixture/local'],
  { cwd, env, windowsHide:true, detached:true, stdio:['ignore','ignore','pipe'] });
const exited = new Promise(resolve=>main.once('close',resolve));
let raw = '', stderr = '', socket;
main.stderr.setEncoding('utf8').on('data', s=>stderr+=s);
const rows = file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse):[];
const call = (tool,args)=>send('CALL '+JSON.stringify([tool,args])+'\r');
const assignment = brief=>({topic:'live-fixture',profile:'project-author',brief});
const folder = id=>path.join(jobs,id);
const job = id=>JSON.parse(fs.readFileSync(path.join(folder(id),'job.json'),'utf8'));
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
  let mark=raw.length;send('/roles\r');await screen('Роли · Developer',mark);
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
  call('roles_dispatch',assignment('First fixture'));
  const first=await until(()=>rows(callsFile)[0],'worker started');
  assert(first.tty);assert(job(first.job).ptyToken);
  assert.equal(job(first.job).ptyBackend,backend.kind);
  if (process.platform === 'linux') {
    const address=liveEndpoint(job(first.job).ptyToken);
    assert.equal(fs.statSync(address).mode & 0o777,0o600);
    assert.equal(fs.statSync(path.dirname(address)).mode & 0o777,0o700);
  }
  assert.equal(job(first.job).sessionOwner,first.job);
  await screen('parent delivery acknowledged',parentMark);
  parentMark=raw.length;
  call('roles_steer',{jobId:first.job,message:'unique queued clarification'});
  await until(()=>fs.readdirSync(path.join(folder(first.job),'steer')).some(n=>n.endsWith('.queued')),'steer queued');
  await screen('parent delivery acknowledged',parentMark);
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
  await until(()=>rows(parent).some(x=>x.customType==='goal-guard-roles.completion'&&x.content.includes('final second receipt')&&x.details.steer.received.length===1),'real report and steer receipt in parent');
  await screen('parent delivery acknowledged',parentMark);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder(first.job),'exit.json'))).code,0);
  call('roles_dispatch',assignment('Warm fixture'));
  const warm=await until(()=>rows(callsFile).find(x=>x.job!==first.job),'warm start');
  assert.equal(job(warm.job).sessionOwner,first.job);assert.notEqual(warm.pid,first.pid);
  assert(warm.live,'same journal contains native user input');
  fs.writeFileSync(gate('warm'),'');
  await until(()=>rows(parent).some(x=>x.customType==='goal-guard-roles.completion'&&x.details.jobIds.includes(warm.job)),'warm completion');
  assert(!fs.existsSync(path.join(tmp,'recursive')));
  console.log(`${backend.kind} /roles: real worker TTY=${first.tty}; pid ${first.pid} stayed the same over detach and reattach; native input + steer, resize, second-client refusal, exit/report and warm reuse OK`);
} finally {
  for(const name of ['first','second','warm']) fs.writeFileSync(gate(name),'');
  // Cleanup only helpers spawned under this fixture's private registry.
  if(fs.existsSync(jobs)) for(const id of fs.readdirSync(jobs).filter(n=>n.length===36)) {
    if(!fs.existsSync(path.join(folder(id),'exit.json'))) { try{process.kill(job(id).pid);}catch{} }
  }
  socket?.destroy();main.kill();await exited;
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:100});
}
