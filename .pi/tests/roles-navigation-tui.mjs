// node .pi/tests/roles-navigation-tui.mjs <Pi dist/cli.js>
// Fullscreen Pi over pipes; fixture journals, no Developer processes or calls to a model.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const cli = path.resolve(process.argv[2] ?? '');
assert(fs.statSync(cli).isFile());
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'roles-nav-')));
const cwd = path.join(tmp, 'work'), profile = path.join(tmp, 'profile'), sessions = path.join(tmp, 'sessions');
const pi = path.join(cwd, '.pi'), setup = path.join(tmp, 'terminal.cjs');
const dir = path.join(profile, 'goal-guard-roles', createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex'));
for (const name of [sessions, path.join(pi,'extensions'), path.join(pi,'lib')]) fs.mkdirSync(name,{recursive:true});
for (const name of ['extensions/roles.ts','lib/roles-monitor.ts','lib/roles-brief.ts','lib/roles-work.ts','lib/roles-profiles.ts','lib/roles-shell.ts','lib/roles-worktree.ts','lib/roles-process.ts','lib/model-activity.ts','lib/roles-stage.ts','lib/goal-process.ts','lib/roles-live.ts']) fs.copyFileSync(new URL('../'+name,import.meta.url),path.join(pi,name));
fs.writeFileSync(setup, 'process.stdin.isTTY=process.stdout.isTTY=true; process.stdout.columns=112; process.stdout.rows=26;');
fs.writeFileSync(path.join(pi,'extensions','fixture-work.ts'), `export default pi => {
  pi.events.on('work:backlog', q=>{if(q.inspect)q.reply({key:'fixture-plan',tasks:['D']});});
  pi.registerCommand('fixture-work', { description: 'Check that retired report integration is absent', handler: (_args, ctx) => {
    let work;
    pi.events.emit('goal-guard-roles.parent-work.v1', { cwd: ctx.cwd, parent: ctx.sessionManager.getSessionFile(),
      sessionId: ctx.sessionManager.getSessionId(), reply: value => { work = value; } });
    ctx.ui.notify('fixture work ' + JSON.stringify(work), 'info');
  }});
};`);
const jobId = randomUUID(), folder = path.join(dir,jobId), journal = path.join(folder,'session.jsonl');
const eventFile = path.join(folder,'events.jsonl');
const parent = path.join(sessions,'parent.jsonl'), other = path.join(sessions,'other.jsonl');
fs.mkdirSync(folder,{recursive:true});
const timestamp = new Date().toISOString(), now = Date.now();
function makeSession(file, name, receipt = false) {
  const id=randomUUID();
  fs.writeFileSync(file,[{type:'session',version:3,id,cwd,timestamp},
    {type:'message',id:'user',parentId:null,timestamp,message:{role:'user',content:`opening ${name}`,timestamp:now}},
    {type:'session_info',id:'name',parentId:'user',timestamp,name},
    ...(receipt?[{type:'custom_message',id:'seen',parentId:'name',timestamp,display:false,content:'fixture receipt',customType:'goal-guard-roles.completion',details:{jobIds:[jobId]}}]:[]),
  ].map(x=>JSON.stringify(x)+'\n').join(''));
  return id;
}
const parentSessionId=makeSession(parent,'Origin main',true);
const secondId=makeSession(other,'Second main');
makeSession(journal,'Developer journal');
// Historical shape: receipt exists, bare PID names the fixture runner, no exit
// or exact process identity. The receipt must not turn into a lease release.
fs.writeFileSync(path.join(folder,'job.json'),JSON.stringify({id:jobId,parent,created:now,pid:process.pid,brief:'Проверить навигацию'}));
const assistant = {api:'fixture',provider:'fixture',model:'fixture',stopReason:'stop',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
const makeEntry=(id,parentId,message)=>({type:'message',id,parentId,timestamp,message:{...(message.role==='assistant'?assistant:{}),...message,timestamp:now}});
const text=(value)=>({type:'text',text:value});
const append=(file,obj)=>fs.appendFileSync(file,JSON.stringify(obj)+'\n');
const slot={enabled:true,parallel:2,model:'fixture/local',reasoning:'low'};
const team={junior:slot,middle:{...slot,enabled:false},senior:{...slot,enabled:false}};
const cfg={active:'low',profiles:{low:team,middle:team,high:team}};
const queueKey=createHash('sha256').update(JSON.stringify([secondId,'fixture-plan','low',team])).digest('hex');
const queued=(taskId,topic)=>({taskId,assignment:{topic,profile:'project-author',level:'junior',shortTitle:'Ready '+topic,brief:'Full brief '+topic+'\n'+('long example\n').repeat(25),files:['example.py'],criteria:['input => output'],testCommand:'check-final'}});
append(other,{type:'custom',id:'queue',parentId:'name',timestamp,customType:'goal-guard-roles.briefs.v1',data:{key:queueKey,items:[queued('D','one'),queued('X','obsolete'),queued('D','two')]}});
append(parent,{type:'custom',id:'model-end',parentId:'seen',timestamp,customType:'roles.model-call.v1',data:{id:'arbitrary-call',role:'Helper:code-read',provider:'new-provider',model:'future-model:free',phase:'stop'}});
append(journal,makeEntry('assistant','name',{role:'assistant',content:[{type:'thinking',thinking:'NEVER_SHOW_REASONING'},text('earliest developer answer'),
  {type:'toolCall',name:'bash',id:'call',arguments:{command:'fixture-cmd --flag value'}}]}));
append(journal,makeEntry('result','assistant',{role:'toolResult',toolName:'bash',toolCallId:'call',isError:false,content:[text('\x1b[31mfirst result\x1b[0m\x1b]2;NEVER_CONTROL_TITLE\x07')]}));
append(journal,makeEntry('long','result',{role:'user',content:Array.from({length:70},(_,i)=>`history row ${i} ${'fill '.repeat(410)}`).join('\n')}));
append(journal,makeEntry('latest','long',{role:'user',content:'initial live tail'}));
append(eventFile,{type:'agent_start'});
const env={...process.env,PI_CODING_AGENT_DIR:profile,PI_PROGRAM_STATUS:'0'};
const flags=['--session-dir',sessions,'--approve','--offline','--no-tools','--no-mcp'];
const child = spawn(process.execPath,['--require',setup,cli,'--session',parent,'--tui-mode','fullscreen',...flags],{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
const closed = new Promise(resolve=>child.once('close',resolve));
let buf='', stderr='', raw='';
const screen=[];
child.stderr.setEncoding('utf8').on('data',s=>{stderr+=s;});
child.stdout.setEncoding('utf8').on('data',s=>{
  raw+=s;
  const frames=(buf+s).split('\x1b[?2026l');buf=frames.pop();
  for(const frame of frames){
    if(frame.includes('\x1b[2J'))screen.length=0;
    for(const m of frame.matchAll(/\x1b\[(\d+);1H\x1b\[2K(.*?)(?=\x1b\[\d+;\d+H|$)/gs))screen[Number(m[1])-1]=stripVTControlCharacters(m[2]).trim();
  }
});
const has = text=>screen.some(line=>line?.includes(text));
async function wait(test, label) {
  for(let i=0;i<200&&child.exitCode===null;i++){if(test())return;await sleep(40);}
  assert.fail(`${label}:\n${screen.join('\n')}\n${stderr}`);
}
const send = input=>child.stdin.write(input);
async function activeActions() {
  send('\r');
  await wait(()=>has('живое подключение недоступно')&&has('Войти в сессию после освобождения'),'explicit active Developer actions');
}
async function chooseView() {
  await activeActions();
  send('\x1b[B\r');
}
let peer, peerClosed;
try {
  const activeId=randomUUID(), activeFolder=path.join(dir,activeId);
  fs.mkdirSync(activeFolder);
  fs.writeFileSync(path.join(activeFolder,'job.json'),JSON.stringify({id:activeId,parent,parentSessionId,created:now,pid:process.pid,brief:'Проверить активное поручение'}));
  await wait(()=>has('Origin main')&&screen.some(line=>line?.startsWith('Developer: 1 · Проверить активное поручение · ответ не подтверждён')),'mixed footer shows exactly the undelivered active job');
  assert(!has('Проверить навигацию')&&!has('выход не подтверждён'));
  fs.writeFileSync(path.join(pi,'roles-profiles.json'),JSON.stringify(cfg));
  await wait(()=>screen.some(line=>line?.includes('Queue 0/2 · Проверить активное поручение')&&!line.includes('Developer:')),'profile slots replace redundant Developer count, keep title');
  fs.unlinkSync(path.join(pi,'roles-profiles.json'));
  await wait(()=>has('Developer: 1 · Проверить активное поручение'),'standalone count restored');
  fs.rmSync(activeFolder,{recursive:true}); // Remove only the synthetic active fixture.
  await wait(()=>!screen.some(line=>line?.startsWith('Developer:')),'footer hidden with only the delivered job left');
  send('/fixture-work\r');
  await wait(()=>has('fixture work undefined'),'retired report bus must have no listener');
  send('/roles\r');
  await wait(()=>has('Роли · Developer')&&has('› ? Developer'),'retained lease is visible separately');
  send('v');await wait(()=>has('new-provider/future-model:free')&&has('время UTC'),'model journal accepts an unknown provider and model');send('\x1b');await wait(()=>has('Роли · Developer')&&has('› ? Developer'),'back to unchanged Developer roster');
  await activeActions(); send('\r');
  await wait(()=>has('ожидание в фоне'),'wait for evidence, not for delivery');
  send('/roles enter\r');
  await wait(()=>has('Аренда фонового Developer не освобождена.'),'receipt cannot release the writer');
  assert(!fs.existsSync(path.join(folder,'view.json'))&&!fs.existsSync(path.join(folder,'exit.json')));
  send('/roles cancel-entry\r');
  await wait(()=>has('Ожидание входа в Developer отменено.'),'clear fixture wait');
  send('/roles\r');
  await wait(()=>has('› ? Developer'),'retained Developer preselected');
  await chooseView();
  await wait(()=>has('только чтение')&&has('initial live tail'),'live history');
  send('\x1b[H'); // Home
  await wait(()=>has('earliest developer answer')&&has('fixture-cmd --flag value')&&has('first result'),'full earlier history');
  assert(!raw.includes('NEVER_SHOW_REASONING')&&!raw.includes('NEVER_CONTROL_TITLE'));
  send('\x1b[F'); // End
  await wait(()=>has('initial live tail')&&has('Хвост'),'resume tail');
  append(eventFile,{type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'live streaming text'}});
  await wait(()=>has('live streaming text'),'streaming update');
  append(journal,makeEntry('new','latest',{role:'assistant',content:[text('committed during viewing')]}));
  append(eventFile,{type:'message_end',message:{role:'assistant',content:[text('committed during viewing')]}});
  await wait(()=>has('committed during viewing')&&!has('live streaming text'),'new committed message');
  append(eventFile,{type:'tool_execution_update',toolCallId:'live-call',toolName:'bash',partialResult:{content:[text('live tool output')]}});
  await wait(()=>has('live tool output'),'live tool result update');
  append(eventFile,{type:'tool_execution_end',toolCallId:'live-call',toolName:'bash'});
  await wait(()=>!has('live tool output'),'transient tool update clears');
  assert(!fs.existsSync(path.join(folder,'view.json')),'no writer lease for active viewing');
  send('\x1b');
  await wait(()=>has('Роли · Developer'),'Esc returns to roster');
  await chooseView();
  await wait(()=>has('только чтение'),'explicit viewing opens again');
  send('o');
  await wait(()=>!has('только чтение')&&has('Origin main'),'O closes without session change');

  // A second Pi owns a main session with no jobs. The first switch must be refused.
  peer=spawn(process.execPath,[cli,'--mode','rpc','--session',other,...flags],{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  peerClosed=new Promise(resolve=>peer.once('close',resolve));
  let peerReady=false;
  peer.stdout.on('data',s=>{if(s.toString().includes('fixture-state'))peerReady=true;});
  peer.stdin.write('{"type":"get_state","id":"fixture-state"}\n');
  await wait(()=>peerReady,'other main lease installed');
  send('/roles\r');
  await wait(()=>has('› ? Developer'),'roles roster again');
  await chooseView();
  await wait(()=>has('только чтение'),'active view before main picker');
  send('m');
  await wait(()=>has('Main-сессии текущего проекта')&&has('Second main'),'discovery without Developer');
  send('\x1b[B\r');
  await wait(()=>has('Main-сессия уже открыта в другом Pi.'),'busy target refused');
  peer.stdin.end(); await peerClosed;
  await wait(()=>has('только чтение'),'viewer retained after refusal');
  send('m');
  await wait(()=>has('Main-сессии текущего проекта'),'reopen main picker');
  send('\x1b[B\r');
  await wait(()=>has('opening Second main')&&!has('только чтение'),'native switch to second main');

  send('/roles\r');
  await wait(()=>has('› ● Developer'),'active Developer on second main');
  await activeActions();
  send('\r');
  await wait(()=>has('ожидание в фоне')&&!has('Роли · Developer'),'non-modal waiting');
  send('/roles cancel-entry\r');
  await wait(()=>has('Ожидание входа в Developer отменено.'),'wait can be cancelled without switching');
  send('/roles enter\r');
  await wait(()=>has('Выбери поручение через /roles.'),'cancelled intent cannot enter');
  send('/roles\r');
  await wait(()=>has('› ● Developer'),'request can be made again');
  await activeActions();
  send('\r');
  await wait(()=>has('ожидание в фоне')&&!has('Роли · Developer'),'wait again');
  send('/roles enter\r');
  await wait(()=>has('Аренда фонового Developer не освобождена.'),'early entry refused by the lease');
  assert(!fs.existsSync(path.join(folder,'view.json')),'waiting does not reserve the journal');

  // The selected job exits, but a newer assignment still owns the same journal.
  const warmId = randomUUID(), warm = path.join(dir,warmId);
  fs.mkdirSync(warm);
  fs.writeFileSync(path.join(warm,'job.json'),JSON.stringify({id:warmId,sessionOwner:jobId,parent,parentSessionId,
    created:now+1,pid:null,starting:true,brief:'Fixture warm assignment'}));
  fs.writeFileSync(path.join(folder,'exit.json'),'{"code":0}');
  await sleep(800);
  assert(!raw.includes('сессия освободилась'),'the old job exiting does not release its newer assignment');
  fs.writeFileSync(path.join(warm,'exit.json'),'{"code":0}');
  await wait(()=>has('сессия освободилась')&&has('• Second main'),'release notice without automatic switching');
  const view = path.join(folder,'view.json');
  assert(!fs.existsSync(view),'readiness does not reserve the journal');
  // A peer claimed the journal after notification but before confirmation.
  fs.writeFileSync(view,JSON.stringify({pid:process.pid,token:randomUUID(),claimedAt:Date.now()}));
  send('/roles enter\r');
  await wait(()=>has('Сессия Developer уже открыта в Pi.')&&has('• Second main'),'late peer writer blocks entry');
  fs.unlinkSync(view);
  send('/roles enter\r');
  await wait(()=>has('• Developer journal')&&!has('только чтение'),'explicit native entry after release');
  assert(fs.existsSync(path.join(folder,'view.json')),'interactive entry holds the writer lease');
  send('/name Developer interactive\r');
  await wait(()=>has('• Developer interactive'),'native command input in the switched session');
  assert.match(fs.readFileSync(journal,'utf8'),/"name":"Developer interactive"/);
  send('/roles\r');
  await wait(()=>has('Роли · Developer')&&has('Оркестратор'),'completed Developer roster');
  send('m');
  await wait(()=>has('Main-сессии текущего проекта')&&has('Second main'),'main list from completed Developer');
  send('\x1b[B\r');
  await wait(()=>has('• Second main')&&!has('• Developer interactive'),'back to second main');
  assert(!fs.existsSync(path.join(folder,'view.json')),'interactive lease released');
  fs.writeFileSync(path.join(pi,'roles-profiles.json'),JSON.stringify(cfg));
  await wait(()=>has('Queue 2/2'),'queue footer on current branch');
  send('/roles queue\r');await wait(()=>has('Готовые брифы')&&has('D · junior · Ready two'),'queue command');
  assert(!has('Ready obsolete'));send('\x1b[B\r');await wait(()=>has('Full brief two'),'enter opens correct brief');
  send('\x1b[B'.repeat(30));await wait(()=>has('check-final')&&has('example.py')&&has('input => output'),'scroll to criteria and check');
  send('\x1b');await wait(()=>has('Готовые брифы'),'back from brief');send('\x1b');await wait(()=>!has('Готовые брифы'),'close queue');
  send('/roles\r');
  await wait(()=>has('Роли · Developer: 0 работают / 2')&&has('Profile ·')&&has('Settings ·')&&has('[Q]'),'completed jobs and team menu');
  send('q');await wait(()=>has('Готовые брифы')&&has('Ready one'),'queue via menu');
  send('\x1b');await wait(()=>has('Роли · Developer: 0 работают / 2'),'back from queue');
  send('p');await wait(()=>has('Roles · Profile')&&has('Сбалансированный'),'quick profile selector');
  send('\x1b');await wait(()=>has('Роли · Developer: 0 работают / 2'),'back from profiles');
  send('s');await wait(()=>has('Roles Settings'),'settings via menu');
  send('\x1b');await wait(()=>has('Роли · Developer: 0 работают / 2'),'back from settings');
  send('\x1b');await wait(()=>!has('Роли · Developer:'),'close menu before queue clear');
  const jobsBefore=fs.readdirSync(dir),jobBefore=fs.readFileSync(path.join(folder,'job.json'),'utf8');
  send('/roles queue clear\r');await wait(()=>has('Очередь очищена: снято брифов — 2')&&has('Queue 0/2'),'clear only prepared work');
  send('/roles queue clear\r');await wait(()=>has('Очередь уже пуста'),'idempotent clear');
  const records=fs.readFileSync(other,'utf8').trim().split('\n').map(JSON.parse).filter(e=>e.customType==='goal-guard-roles.briefs.v1');
  assert.equal(records.length,2);assert.deepEqual(records.at(-1).data,{key:queueKey,items:[]});
  assert.deepEqual(fs.readdirSync(dir),jobsBefore);assert.equal(fs.readFileSync(path.join(folder,'job.json'),'utf8'),jobBefore);
  send('/roles queue\r');await wait(()=>has('В запасе нет готовых брифов')&&!has('Ready one'),'cleared queue view');
  send('\x1b');await wait(()=>!has('В запасе нет готовых брифов'),'exit empty queue');
  send('/roles\r');await wait(()=>has('Роли · Developer: 0 работают / 2'),'return to menu after clear');
  send('\x1b[B\x1b[B\x1b[B\x1b[B\x1b[B\r');
  await wait(()=>has('• Developer interactive'),'direct entry into completed Developer still works');
  send('/roles\r');
  await wait(()=>has('Роли · Developer')&&has('Оркестратор'),'Developer roster before return');
  send('o');
  await wait(()=>has('• Origin main'),'O returns to the orchestrator');
  send('/roles queue\r');await wait(()=>has('Queue 0/2')&&has('В запасе нет готовых брифов'),'no other parent briefs');assert(!has('Ready two'));send('\x1b');
  assert(!fs.existsSync(path.join(folder,'view.json')),'return to orchestrator releases interactive lease');
  // Two TUI processes, same project and same profile. Only the second opts out.
  await wait(()=>!has('В запасе нет готовых брифов')&&has('Queue 0/2'),'original footer');
  const teamFile=path.join(pi,'roles-profiles.json'),teamBefore=fs.readFileSync(teamFile,'utf8');
  const openPeer=()=>{
    peer=spawn(process.execPath,['--require',setup,cli,'--session',other,'--tui-mode','fullscreen',...flags],{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    peerClosed=new Promise(resolve=>peer.once('close',resolve));let seen='';
    for(const stream of [peer.stdout,peer.stderr])stream.setEncoding('utf8').on('data',s=>seen+=stripVTControlCharacters(s));
    return text=>text?seen.includes(text):seen.slice(-850);
  };
  const pendingId=randomUUID(),pendingDir=path.join(dir,pendingId);fs.mkdirSync(pendingDir);
  fs.writeFileSync(path.join(pendingDir,'job.json'),JSON.stringify({id:pendingId,parent:other,parentSessionId:secondId,created:Date.now(),pid:null,starting:true,brief:'Pending before toggle'}));
  const passiveReceipts=()=>fs.readFileSync(other,'utf8').trim().split('\n').map(JSON.parse).filter(e=>e.customType==='goal-guard-roles.completion'&&e.details.workResult===pendingId);
  let peerHas=openPeer();await wait(()=>peerHas('Queue 0/2')&&peerHas('Pending before toggle'),'peer started with team');
  peer.stdin.write('/roles off\r');await wait(()=>peerHas('Roles отключён'),'peer disabled Roles');
  send('/roles\r');await wait(()=>has('Роли · Developer')&&has('Queue 0/2'),'first session still has its team');send('\x1b');
  assert.equal(fs.readFileSync(teamFile,'utf8'),teamBefore);
  assert(!fs.readFileSync(parent,'utf8').includes('goal-guard-roles.session-mode.v1'));
  await wait(()=>fs.readFileSync(other,'utf8').includes('goal-guard-roles.session-mode.v1'),'off entry flushed');
  fs.writeFileSync(path.join(pendingDir,'exit.json'),JSON.stringify({code:1}));
  await wait(()=>passiveReceipts().length,'passive report delivered while off');
  assert.equal(passiveReceipts()[0].details.passive,true);assert(!peerHas('Unknown provider'));
  peer.kill();await peerClosed;
  peerHas=openPeer();await wait(()=>peerHas('Second main'),'reopened peer');await sleep(450);
  peer.stdin.write('/roles\r');await wait(()=>peerHas('Roles отключён')||peerHas('Роли · Developer'),'reopened peer answered');
  assert(peerHas('Roles отключён'),peerHas());
  assert(!peerHas('Queue 0/2'));peer.stdin.write('/roles on\r');await wait(()=>peerHas('Queue 0/2'),'reenabled only second session');
  assert.equal(passiveReceipts().length,1);assert.equal(fs.readFileSync(teamFile,'utf8'),teamBefore);peer.kill();await peerClosed;
  console.log('Roles mode: independent simultaneous TUIs, profile unchanged, off survives restart and on restores footer.');
  assert.doesNotMatch(stderr+screen.join('\n'),/Failed to load extension|extension error/i);
  console.log('roles navigation: receipted legacy PID is uncertain, no external report wait, lease retained; warm owner, explicit entry, read-only view, O/M return');
} finally {
  if(peer && peer.exitCode===null){peer.stdin.end();await peerClosed;}
  child.kill();await closed;
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:100});
}
