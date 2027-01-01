import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {developerShellIssue as issue,tempEnv} from '../lib/roles-shell.ts';

import {quietTools,QUIET_FILE,quietAlert,longToolDraft,loopMonitor,stopSummary} from '../lib/roles-monitor.ts';

test('Developer: block filesystem searches, not project paths or search patterns',()=>{
  for(const cmd of ['find . -name x; ls tmp; find / -name "aster_run_control*" -path "*cache*" 2>/dev/null | head -3',
    'find -L "D:/" -name test','/usr/bin/find /d/ -name x','rg --files /','rg -n foo /mnt/c','grep -rn needle /',
    'Get-ChildItem -Path C:\\ -Recurse','find project / -name input'])assert.equal(issue(cmd,'unused'),'rootSearch',cmd);
  for(const cmd of ['find . -name x','find project -path /','find /d/project -type f','rg "find /" project','grep / project/file','rg -n foo project','rg --files "D:/project"'])assert.equal(issue(cmd,'unused'),undefined,cmd);
});
test('unfinished tool silence: reset on progress, end and shutdown; concurrent calls independent',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roles-quiet-')),file=path.join(dir,QUIET_FILE);
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const q=quietTools(()=>dir);q.start('a');q.start('b');t.mock.timers.tick(200000);q.update('a');q.end('b');t.mock.timers.tick(120000);assert(!fs.existsSync(file));
  q.clear();t.mock.timers.tick(300000);assert(!fs.existsSync(file));
  q.start('a');q.start('b','bash');q.end('a');t.mock.timers.tick(300000);assert.equal(JSON.parse(fs.readFileSync(file)).ms,300000);
  assert(!quietAlert(file));q.update('b','bash');assert(!fs.existsSync(file));t.mock.timers.tick(300000);
  fs.writeFileSync(file,JSON.stringify({at:Date.now()-301000,tool:'bash'}));assert.match(quietAlert(file),/bash: 10 мин/);
  q.end('b');assert(!quietAlert(file));assert(!fs.existsSync(file));
});

test('pytest loops survive different diagnostic output and durations, not edits or changed outcomes',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roles-passes-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const monitor=loopMonitor();let i=0;
  const call=(command,text,fail=false)=>{
    const id=String(++i);return monitor({turnIndex:i,message:{role:'assistant',content:[{type:'toolCall',name:'bash',id,arguments:{command}}]},toolResults:[{toolCallId:id,toolName:'bash',isError:fail,content:[{type:'text',text}]}]},dir,['sample.py'],i>7);
  };
  const run=(n=117)=>call(`python -m pytest suite${n} | tail -3`,`${n} passed in 17.${i}s`);
  assert(!run());assert(!run());fs.writeFileSync(path.join(dir,'sample.py'),'change');assert(!run());assert(!run());
  assert(!call('pytest suite117','1 failed',true));
  for(let j=1;j<=6;j++){
    assert(!call('python diagnose.py',`label ${j}`));const result=run();
    if(j===3)assert.match(result.warning,/Три/);else if(j===5)assert.match(result.warning,/отчёт сейчас/);
    else if(j===6){assert.equal(result.stop.repeats,6);const file=path.join(dir,'stop.json');fs.writeFileSync(file,JSON.stringify(result.stop));assert.match(stopSummary(file),/6 раз по 117 passed/);}
    else assert(!result);
    if(j<6)assert(!run(15));
  }
  for(let j=0;j<10;j++)assert(!call('pytest suite117',`${j+1} passed in 1s`));
});

test('assigned pytest survives long diagnostic gaps; edits and failures reset, other commands expire',()=>{
  const m=loopMonitor(),cmd='python -m pytest test_case.py';let i=0;
  function run(name,command,text,err=false){const id=String(++i);return m({turnIndex:i,message:{role:'assistant',content:[{type:'toolCall',id,name,arguments:{command}}]},toolResults:[{toolName:name,toolCallId:id,isError:err,content:[{type:'text',text}]}]},'.',['sample.py'],false,undefined,cmd);}
  const pass=(c=cmd)=>{for(let k=0;k<12;k++)run('bash','git diff '+i,String(i));return run('bash',c,`122 passed in ${i}s`);};
  for(let k=0;k<7;k++)assert(!pass(cmd+' | tail'));
  assert(!pass());assert(!pass());run('edit','','changed');assert(!pass());assert(!pass());run('bash',cmd,'1 failed',true);
  assert(!pass());assert(!pass());assert.match(pass().warning,/Три/);assert(!pass());assert.match(pass().warning,/Пять/);assert.equal(pass().stop.repeats,6);
});

test('long draft advisory targets actual Qwen tool responses only, not reports or tool arguments',()=>{
  const text={type:'text',text:'x'.repeat(2000)},call={type:'toolCall',name:'read',arguments:{path:'x'.repeat(3000)}};
  const m={role:'assistant',stopReason:'toolUse',provider:'free-claude-code',model:'llamacpp/qwen4-35b-a3b',content:[text,call]};
  assert(longToolDraft(m));for(const change of [{stopReason:'stop'},{model:'other'},{content:[text]},{content:[call]},{content:[{type:'thinking',thinking:text.text},call]}])assert(!longToolDraft({...m,...change}));
});
function refusals(dir='.',files=[]){
  let i=0;const monitor=loopMonitor();
  function call(command,text,receipt,failed=!!receipt){
    const id=String(++i),toolName='bash';
    const event={turnIndex:i,message:{role:'assistant',content:[{type:'toolCall',name:toolName,id,arguments:{command}}]},toolResults:[{toolName,toolCallId:id,isError:failed,content:[{type:'text',text}]}]};
    return monitor(event,dir,files,false,receipt?{id:receipt==='stale'?'old':id,kind:receipt}:undefined);
  }
  return {
    deny:(kind='replace',body='blocked',failed=true)=>call(`${body}; echo D${i}`,'Roles: refused',kind,failed),
    probe:(value='',body='probe')=>call(`${body}; echo G${i}`,`C:\\jobs\\12345678-1234-1234-1234-123456789abc\\tmp\\tmp${String(i).padStart(8,'0')}\r\n${value}G${i}\n`),
  };
}
test('guard refusals alternate with the same temp probe: warn, notify, stop without leaking the command',()=>{
  const f=refusals();
  for(let n=1;n<=6;n++){
    if(n>1)assert(!f.probe());
    const r=f.deny();
    if(n===3)assert.match(r.warning,/отклонил/);
    else if(n===5)assert.equal(r.notify,true);
    else if(n===6)assert.deepEqual(r.stop,{kind:'refusal',first:1,last:11,repeats:6,period:2});
    else assert(!r);
  }
});
test('guard loop needs matched refusals and a stable intervening result, command and reason',()=>{
  for(const variant of ['untrusted','stale','success','body','reason','probe','progress','pytest','extra']){
    const f=refusals();
    for(let i=0;i<9;i++){
      const kind=variant==='untrusted'?null:variant==='stale'?'stale':variant==='reason'&&i%2?'delete':'replace';
      assert(!f.deny(kind,variant==='body'?`blocked ${i}`:'blocked',variant!=='success'),variant);
      assert(!f.probe(variant==='progress'?`new result ${i}\n`:'',variant==='probe'?`probe ${i}`:variant==='pytest'?'pytest suite':'probe'),variant);
      if(variant==='extra')assert(!f.probe());
    }
  }
});
test('real file progress breaks an alternating refusal sequence',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roles-refusal-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const f=refusals(dir,['file.py']);
  for(let i=0;i<7;i++){
    assert(!f.deny());assert(!f.probe());fs.writeFileSync(path.join(dir,'file.py'),'x'.repeat(i+1));
  }
});
function repairFixture(){
  const monitor=loopMonitor();let i=0;
  function send(name,args,text='',isError=false,paired=true){
    const id=String(++i);
    return monitor({turnIndex:i,message:{role:'assistant',content:[{type:'toolCall',name,id,arguments:args}]},toolResults:[{toolCallId:paired?id:'wrong',toolName:name,isError,content:[{type:'text',text}]}]},'.',[],false);
  }
  const edit=(path='project/test_fit.py',error=false)=>send('edit',{path},'',error);
  const run=(label='publish',error='assert 0 == 1')=>send('bash',{command:`python -m pytest -k fit ${i%2?'| tail -4':''}`},`E     ${error}\r\nFAILED project/test_fit.py::TestFit::test_fit[${label}] - case ${i}\r\n1 failed, 2 passed`,i%2===0);
  return {send,edit,run};
}
test('pytest test-only repair: one advisory after five edit rounds, never a stop, even with changing traces and masked exits',()=>{
  const {send,edit,run}=repairFixture();assert(!run());
  for(let i=1;i<=10;i++){
    edit();send('write',{path:'project\\fit_test.py'});send('read',{path:'project/fit.py'});
    const result=run();
    if(i===5){assert.deepEqual(Object.keys(result),['advice']);assert.match(result.advice,/Не меняй существующие API или старые проверки/);assert(!result.advice.includes('publish'));}
    else assert(!result);
  }
});
test('pytest repair advice needs a recurring diagnostic on distinct versions, including split trace and summary',()=>{
  const f=repairFixture();
  for(let i=0;i<8;i++){f.edit();assert(!f.run('publish',`assert ${i} == 99`));}
  const trace=()=>f.send('bash',{command:'pytest -k fit | grep Error'},'E   KeyError: missing');
  assert(!trace());assert(!trace());assert.match(trace().warning,/Повторяются/); // ordinary loop detection still runs
  f.edit();assert(!f.run('publish',''));assert(!trace());
  f.edit();assert(!f.run('publish',''));assert(trace()?.advice);
});
test('pytest repairs do not pool parameter cases, reruns, failed edits or rounds across a reset',()=>{
  for(const reset of [f=>f.edit('project/fit.py'),f=>f.run('stop'),f=>f.send('bash',{command:'pytest'},'2 passed, 3 deselected in 0.1s'),f=>f.send('edit',{path:'test_fit.py'},'',false,false)]){
    const f=repairFixture();assert(!f.run());
    for(let i=0;i<4;i++){f.edit();assert(!f.run());}
    reset(f);f.edit();assert(!f.run());
  }
  const f=repairFixture();
  for(let i=0;i<10;i++){f.edit('test_fit.py',true);assert(!f.run());}
  for(let i=0;i<10;i++){f.edit();assert(!f.run(i%2?'publish':'stop'));}
});

// Dangerous strings are inputs to the preflight, never evaluated.
test('Developer: reject destructive shell operations in compounds and inline interpreters',()=>{
  for(const cmd of [
    'diff a b && echo IDENTICAL; rm -rf D:/tmp_revert /tmp/reader_fixed.py /tmp/revert_check.py',
    'rm -r "$PI_JOB_TMP"','rm -fr -- /tmp/x','/bin/rm --recursive --force x',
    'bash -c "rm -R x"','cmd.exe /c rd /s /q x','find src -delete',
    'powershell -NoProfile -Command "Remove-Item -Path D:/tmp_revert -Force -Recurse"',
    'pwsh -c "Get-ChildItem x | del -Recurse"','[System.IO.Directory]::Delete($p,$true)',
    `python -c "import shutil; shutil.rmtree('x')"`,
    `python - <<'PY'\nfrom shutil import rmtree\nrmtree('x')\nPY`,
    `python -c "import os; os.remove('code.py')"`,
    `python -c "from pathlib import Path; Path('x').unlink()"`,
    `node -e "require('fs').rmSync('x',{recursive:true})"`,
    'git clean -fdx','rm -- "$PI_JOB_TMP/../outside"','rm -- "$PI_JOB_TMP/*"',
  ])assert.equal(issue(cmd,'unused'),'delete',cmd);
});

test('Developer: working sources cannot be substituted by common shell writes',()=>{
  for(const cmd of [
    'cp /tmp/x src/code.py && pytest; cp /tmp/backup src/code.py',
    'mv saved.py src/code.py','git restore -- src/code.py','git reset --hard',
    'sed -i "s/a/b/" a.py','cat > src/a.py','echo text >> "src/a.py"','echo text | tee src/a.py',
    'pwsh -c "Copy-Item x src/a.py"','Set-Content -Path src/a.py -Value x',
    `python -c "open('src/a.py','wb').write(b'')"`,
    `python -c "import pathlib; pathlib.Path('x').write_text('')"`,
    `python -c "import shutil; shutil.copy2('a','b')"`,
    `python -c "import os; os.replace('a','b')"`,
    `node -e "fs.writeFileSync('src/a.py','x')"`,
  ])assert.equal(issue(cmd,'unused'),'replace',cmd);
});

test('Developer: tests, reads, stderr merging and native temporary fixtures remain usable',()=>{
  for(const cmd of [
    'project/.venv/Scripts/python.exe -B -m pytest -q project/scripts/afk/test_stage.py',
    'cd D:/fixture && project/.venv/Scripts/python.exe -m pytest 2>&1 | tail -8',
    'node --test tests/*.mjs','git diff -- src/code.py','rg -n "rm -rf" src/code.py',
    'test -f src/code.py && grep needle src/code.py >/dev/null',
    `python -c "import copy; print(copy.deepcopy({}))"`,
    `python -c "import tempfile; print(tempfile.TemporaryDirectory())"`,
    `python -c "print(open('src/code.py', 'r').read())"`,
  ])assert.equal(issue(cmd,'unused'),undefined,cmd);
});

test('Developer temporary roots: unique, never adopted; cleanup only of one own leaf',t=>{
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'roles temp ')));
  t.after(()=>fs.rmSync(base,{force:true,recursive:true}));
  const a=path.join(base,'a'),b=path.join(base,'b');fs.mkdirSync(a);fs.mkdirSync(b);
  const env=tempEnv(a),other=tempEnv(b);assert.notEqual(env.TMPDIR,other.TMPDIR);assert.throws(()=>tempEnv(a));
  const own='rm -- "$PI_JOB_TMP/foo.py"';
  assert.equal(issue(own,a,env),undefined);assert.equal(issue(own,a,other),'delete');
  assert.equal(issue('cp src/code.py "${PI_JOB_TMP}/foo.py"',a,env),undefined);
  for(const cmd of ['rm -rf "$PI_JOB_TMP/foo.py"','rm -- $PI_JOB_TMP/foo.py','rm -- "$PI_JOB_TMP/."','rm -- "$PI_JOB_TMP/../x"','rm -- "$PI_JOB_TMP/dir/x"','rm -- "$PI_JOB_TMP/*"','rm -- "$PI_JOB_TMP/foo.py"; echo ok','PI_JOB_TMP=/tmp; '+own])assert.equal(issue(cmd,a,env),'delete',cmd);
  const file=path.join(env.TMP,'foo.py');fs.writeFileSync(file,'ok');assert.equal(issue(own,a,env),undefined);
  fs.linkSync(file,path.join(other.TMP,'other'));assert.equal(issue(own,a,env),'delete');
  assert.equal(issue('cp src/code.py "$PI_JOB_TMP/foo.py"',a,env),'replace');
  fs.unlinkSync(file);fs.mkdirSync(file);assert.equal(issue(own,a,env),'delete');
});
