import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {explainsIdle,explainsReserve,checkAfkCommand,checkParallel,WorkConflict,sliceInput,sliceBrief,toolFact,testCounts,resultFact,workEvidence} from '../lib/roles-work.ts';

function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'roles-slices-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'src'));
  return root;
}
const a={topic:'part-a',split:true,files:['src/a.py','src/test_a.py']};
const b={topic:'part-b',split:true,files:['src/b.py','src/test_b.py']};
test('soloReason: inspect sibling branches, not just the dependent integration',()=>{
  const a='файлы | обновить обработчик | один и тот же runner.py | оба меняют start()',b='ресурс | проверить ввод | устройство занято | владелец ведёт бой';
  const last='остаток | проверить восстановление | чтение и запись уже приняты';
  for(const s of ['запас | H | для дообучения нет подтверждённых групп','запас | H | нет групп | обучение требует входа'])assert(explainsReserve(s));
  for(const s of ['запас | H | нет','запас | H | оба места заняты','запас | H |','запас | H'])assert(!explainsReserve(s));
  for(const s of [a,b,a+'\n'+b,last])assert.equal(explainsIdle(s),true,s);
  for(const s of ['интеграция ждёт A и B','вход | источник | нет схемы','вход | источник | нет схемы | нет схемы',a+'\n'+last,a+'\nнет пары','остаток | нет задач | нет','доступ | запись | — | тест невозможен'])assert.equal(explainsIdle(s),false,s);
});
test('two independent topics only; unknown scope, shared tests, aliases and Sol serialize',t=>{
  const root=fixture(t);
  fs.symlinkSync(path.join(root,'src'),path.join(root,'alias'),'junction');
  checkParallel(root,b,[a]); checkParallel(root,{},[]);
  for(const bad of [a,{}, {...b,files:undefined},{...b,indivisible:'single invariant'},
    ...['src/../src/a.py','SRC\\TEST_A.py',path.join(root,'src','a.py'),'alias/a.py'].map(f=>({...b,files:[f]}))]){
    assert.throws(()=>checkParallel(root,bad,[a]));
  }
  assert.throws(()=>checkParallel(root,b,[{...a,split:false}]),WorkConflict);
  assert.throws(()=>checkParallel(root,b,[{...a,indivisible:'atomic'}]));
  assert.throws(()=>checkParallel(root,{topic:'third',files:['third.py']},[a,b]));
});
test('snapshot, concrete file scope and original acceptance criteria',t=>{
  const cwd=fixture(t),job={files:['src/a.py'],criteria:['negative → refused'],testCommand:'python -B tests.py'};
  const copy=sliceInput(cwd,job); job.files[0]='b';job.criteria[0]='pass';
  assert.match(sliceBrief(copy),/negative → refused[\s\S]+src\/a.py[\s\S]+python -B tests.py/);
  for(const bad of [{files:[]},{files:['src']},{files:['../outside']},{files:['src/*.py']},{criteria:[' ']},{testCommand:3},{indivisible:'  '}])assert.throws(()=>sliceInput(cwd,bad));
});
test('Windows AFK: detect WindowsApps before dispatch, not an explicit interpreter or a working PATH',t=>{
  const root=fixture(t),alias=path.join(root,'WindowsApps'),real=path.join(root,'env');
  for(const d of [alias,real]){fs.mkdirSync(d);fs.writeFileSync(path.join(d,'python.exe'),'');}
  const job={testCommand:'python -m pytest -q project/scripts/afk/test_guarded_stage_resume.py'};
  assert.throws(()=>checkAfkCommand(job,'win32',[alias,real].join(path.delimiter)),/WindowsApps/);
  assert.throws(()=>checkAfkCommand({files:['project/scripts/afk/foo.py'],testCommand:'python -m pytest'},'win32',alias),/WindowsApps/);
  checkAfkCommand(job,'win32',[real,alias].join(path.delimiter));
  checkAfkCommand(job,'linux',alias);
  checkAfkCommand({testCommand:'python -m pytest tests/other.py'},'win32',alias);
  checkAfkCommand({testCommand:'"$LOCALAPPDATA/AdbAutoPlayer/python.exe" -B -m pytest project/scripts/afk/test.py'},'win32',alias);
});
function evidence(cwd,pty=false){
  const ev=workEvidence(cwd,{files:['src/a.py'],testCommand:'python -B tests.py'});
  let n=0;
  function tool(name,args,isError=false,text=''){
    const call={type:'toolCall',id:String(++n),name,arguments:args},content=[{type:'text',text}];
    ev.observe({role:'assistant',content:[pty?toolFact(call,cwd):call]});
    ev.observe({role:'toolResult',toolName:name,toolCallId:call.id,isError,...(pty?resultFact(content):{content})});
  }
  return {ev,tool,run:(err=false)=>tool('bash',{command:'python -B tests.py'},err,err?'2 failed':'42 passed, 1 skipped in 10s')};
}
for(const pty of [true,false])test(`${pty?'PTY':'JSON'}: no credit for prose, unrelated or failed commands, stale checks or foreign files`,t=>{
  const {ev,tool,run}=evidence(fixture(t),pty);
  ev.observe({role:'assistant',content:[{type:'text',text:'done 70 passed'}]});
  ev.observe({role:'toolResult',toolName:'bash',toolCallId:'orphan',isError:false});
  tool('bash',{command:'echo 70 passed'},false,'70 passed');
  assert.match(ev.summary(),/нет результата заданной команды/);
  run(true); assert.match(ev.summary(),/ошибка команды.*2 failed/);
  tool('edit',{path:'src/a.py'});run();assert.match(ev.summary(),/src\/a.py.*успешно.*42 passed, 1 skipped/);
  tool('edit',{path:'src/a.py'},true);assert.doesNotMatch(ev.summary(),/устарела/);
  tool('bash',{command:'python other.py'});assert.match(ev.summary(),/устарела/);
  run();tool('write',{path:'src/other.py'});assert.match(ev.summary(),/выход за границы.*устарела/);
  run(true);assert.match(ev.summary(),/ошибка команды/);assert.doesNotMatch(ev.summary(),/42 passed/);
});
for(const pty of [true,false]){
  test(`${pty?'PTY':'JSON'}: only literal project cd plus exact test matches`,t=>{
    const cwd=fixture(t),root=cwd.split(path.sep).join('/'),cmd='python -B tests.py';
    for(const wrapper of [`cd ${root} && `,`cd -- "${root}" && `,`cd '${root}/' && `]){
      const {ev,tool}=evidence(cwd,pty);tool('bash',{command:wrapper+cmd},false,'16 passed');
      assert.match(ev.summary(),/успешно \(16 passed\) #1 cd корня/);
      tool('edit',{path:'src/a.py'});assert.match(ev.summary(),/устарела/);
    }
    for(const command of [`cd ${root}/src && ${cmd}`,`cd ${root}/src/.. && ${cmd}`,`cd "$PWD" && ${cmd}`,`cd ${root} ; ${cmd}`,`cd ${root} && ${cmd} | tail`,`cd ${root} && ${cmd} -k one`,`cd ${root} && ${cmd}; true`,`echo ${cmd}`]){
      const {ev,tool}=evidence(cwd,pty);tool('bash',{command},false,'16 passed');assert.match(ev.summary(),/нет результата заданной команды/,command);
    }
  });
  test(`${pty?'PTY':'JSON'}: shell substitution, hidden failure and cleanup remain visible after a final green run`,t=>{
    const cwd=fixture(t),root=cwd.split(path.sep).join('/'),{ev,tool}=evidence(cwd,pty);
    tool('bash',{command:'python -c "secret"'},true,'Command exited with code 49');
    tool('bash',{command:'cp /tmp/private src/a.py; echo RESTORED'},false,'cp: cannot stat /tmp/private\nRESTORED');
    tool('bash',{command:'cp /tmp/x src/a.py && pytest -k one | tail; cp /tmp/f src/a.py'},false,'2 failed, 14 deselected in 0.30s\nRESTORED');
    tool('bash',{command:'rm -rf /tmp/private'});
    for(let i=0;i<16;i++)tool('bash',{command:'grep word src/a.py'});
    tool('edit',{path:'src/a.py'});tool('bash',{command:`cd ${root} && python -B tests.py`},false,'16 passed in 0.39s');
    const s=ev.summary();assert.match(s,/#21 edit: успех a.py.*#22 bash: успех.*проверка: команда завершилась успешно \(16 passed\) #22 cd корня/);
    assert.match(s,/exit 49.*диагностика ошибки при успехе shell.*2 failed, 14 deselected при успехе shell/);
    assert.match(s,/действия shell .*cp.*rm -rf/);assert.doesNotMatch(s,/private|secret|RESTORED/);
    tool('bash',{command:'python -B tests.py'},false,'2 failed');assert.match(ev.summary(),/проверка: противоречие/);
    tool('bash',{command:'pip install pytest && echo data > out'});assert.match(ev.summary(),/устарела.*запись.*зависимости/);
  });
}
test('PTY projection retains no source, shell command or raw output',()=>{
  const a=toolFact({name:'bash',id:'a',arguments:{command:'echo secret'}});
  const b=toolFact({name:'edit',id:'b',arguments:{path:'code.py',edits:['secret']}});
  const c=toolFact({name:'bash',id:'c',arguments:{command:'cd /secret && cp secret private; rm -rf secret'}},'/secret');
  const d=resultFact([{type:'text',text:'cp: cannot stat secret\n2 failed, 14 deselected'}]);
  assert.doesNotMatch(JSON.stringify([a,b,c,d]),/secret|private|cannot stat/);
  assert.equal(testCounts([{type:'text',text:'secret\nRan 12 tests in 4s\nOK'}]),'Ran 12 tests');
});
