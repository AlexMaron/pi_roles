import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {prepareTree,reviewGuide,reviewTree,acceptTree,retireTree,resumeGitFact,checkWorkerTree,treeShellIssue,treeShellReason} from '../lib/roles-worktree.ts';
const git=(dir,...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
function fixture(t){
  const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'roles-tree-'))),main=path.join(cwd,'project');
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:5,retryDelay:120}));
  fs.mkdirSync(main);fs.mkdirSync(path.join(cwd,'.pi'));
  git(main,'init','-q','-b','main');git(main,'config','user.name','test');git(main,'config','user.email','test@localhost');
  fs.writeFileSync(path.join(main,'a.py'),'original');fs.writeFileSync(path.join(main,'b.py'),'unchanged');
  git(main,'add','.');git(main,'commit','-qm','base');
  assert.equal(prepareTree(cwd,randomUUID()),undefined);
  fs.writeFileSync(path.join(cwd,'.pi','roles-worktree.json'),JSON.stringify({repo:'project'}));
  return {cwd,main};
}
const read=(root,f)=>fs.readFileSync(path.join(root,'project',f),'utf8');
const write=(root,f,v)=>fs.writeFileSync(path.join(root,'project',f),v);
test('resume reports the configured Git HEAD and time, distinguishes untracked and staged files, no paths or commit subject',t=>{
  const {cwd,main}=fixture(t);const first=resumeGitFact(cwd);
  assert(first.includes(git(main,'log','-1','--format=%H %cI')));assert.match(first,/чистая/);
  write(cwd,'private-name','data');assert.match(resumeGitFact(cwd),/незакоммиченные/);git(main,'add','private-name');
  const staged=resumeGitFact(cwd);assert.match(staged,/незакоммиченные/);assert(!staged.includes('private-name'));
  git(main,'commit','-qm','private subject');const next=resumeGitFact(cwd);assert.notEqual(next,first);assert.match(next,/чистая/);assert(!next.includes('private'));
  fs.unlinkSync(path.join(cwd,'.pi','roles-worktree.json'));assert.equal(resumeGitFact(cwd),undefined);
});
test('review guide locates the session and shows exactly the staged snapshot, not newer edits or HEAD',t=>{
  const {cwd,main}=fixture(t),files=['project/a.py','project/new file.py'];
  const {root,tree}=prepareTree(cwd,randomUUID(),files);
  write(root,'a.py','reviewed');write(root,'new file.py','added');
  const result=reviewTree(cwd,tree,files),sessionFile=path.join(cwd,'session owner','session.jsonl');
  const guide=reviewGuide(tree,result.tree,sessionFile);
  assert(guide.includes(JSON.stringify(sessionFile.split(path.sep).join('/'))));
  const cmd=guide.split('\n')[0].split(': ').at(-1).split(' ');
  assert.deepEqual(cmd,['git','-C','project','diff','--no-ext-diff','--no-textconv',tree.base,result.tree]);
  write(root,'a.py','later');write(cwd,'b.py','unrelated');git(main,'commit','-qam','other');
  const patch=execFileSync(cmd[0],cmd.slice(1),{cwd,encoding:'utf8'});
  assert.match(patch,/\+reviewed/);assert.match(patch,/\+added/);assert.doesNotMatch(patch,/later|unrelated/);
  for(const repo of ['my project','x;echo','$(whoami)','..'])assert(!reviewGuide({...tree,repo},result.tree,sessionFile).includes('git -C'));
  assert(!reviewGuide(tree,'HEAD;echo',sessionFile).includes('git -C'));
});
test('staged deletion is rechecked on each accept, with no main update on rejection',t=>{
  const {cwd,main}=fixture(t),files=['project/a.py'],id=randomUUID(),{root,tree}=prepareTree(cwd,id,files);
  fs.unlinkSync(path.join(root,files[0]));const hash=reviewTree(cwd,tree,files).tree;
  const before=git(main,'rev-parse','HEAD');let checks=0;
  const apply=ok=>acceptTree(cwd,tree,files,hash,id,changes=>{
    assert.deepEqual(changes,[{from:'project/a.py'}]);checks++;if(!ok)throw Error('missing decision');
  });
  assert.throws(()=>apply(false),/missing decision/);assert.equal(git(main,'rev-parse','HEAD'),before);assert.equal(read(cwd,'a.py'),'original');
  apply(true);assert.equal(checks,2);assert(!fs.existsSync(path.join(main,'a.py')));assert.equal(read(cwd,'b.py'),'unchanged');
});
test('three independent copies, delayed acceptance, disjoint integration and Shared task refresh',t=>{
  const {cwd,main}=fixture(t),paths=['a.py','b.py','new test.py'];
  const jobs=paths.map(f=>{const files=['project/'+f],id=randomUUID();return {...prepareTree(cwd,id,files),files,id,f};});
  for(const [i,j] of jobs.entries()){
    checkWorkerTree(cwd,j.tree,j.root);assert.throws(()=>checkWorkerTree(cwd,j.tree,cwd));
    assert.equal(read(j.root,'a.py'),'original');write(j.root,j.f,'result'+i);
    j.review=reviewTree(cwd,j.tree,j.files);assert.deepEqual(j.review.paths,[j.f]);
    assert.equal(read(cwd,'a.py'),'original');assert.equal(git(main,'status','--porcelain'),'');
  }
  for(const j of jobs){const result=acceptTree(cwd,j.tree,j.files,j.review.tree,j.id);assert.equal(git(main,'rev-parse','HEAD'),result.commit);assert.equal(read(cwd,j.f),read(j.root,j.f));}
  assert(retireTree(cwd,jobs[2].tree));assert(!fs.existsSync(path.join(jobs[2].root,'project')));assert(fs.existsSync(jobs[2].root));
  const next=prepareTree(cwd,randomUUID(),jobs[0].files,jobs[0].tree,true);
  assert.equal(next.root,jobs[0].root);assert.equal(read(next.root,'new test.py'),'result2');assert.equal(read(next.root,'b.py'),'result1');
  assert.equal(git(main,'status','--porcelain'),'');
});
test('reject outside scope, stale review, dirty checkout, changed branch and file conflicts without overwriting data',t=>{
  const {cwd,main}=fixture(t),files=['project/a.py'];
  for(const wrong of [undefined,['project/../project/a.py'],['other/a.py'],['project/.git/config'],['project/.venv/x']])assert.throws(()=>prepareTree(cwd,randomUUID(),wrong));
  const id=randomUUID(),{root,tree}=prepareTree(cwd,id,files);
  write(root,'a.py','proposal');write(root,'extra.py','oops');assert.throws(()=>reviewTree(cwd,tree,files),/границами/);fs.unlinkSync(path.join(root,'project','extra.py'));
  const review=()=>reviewTree(cwd,tree,files).tree,approve=hash=>acceptTree(cwd,tree,files,hash,id);
  const stale=review();write(root,'a.py','corrected');assert.throws(()=>approve(stale),/изменился/);
  const fixed=review();write(cwd,'a.py','owner');assert.throws(()=>approve(fixed),/незакоммиченные/);
  assert.throws(()=>prepareTree(cwd,randomUUID(),files),/незакоммиченные/);
  git(main,'commit','-qam','owner');assert.throws(()=>approve(fixed),/Конфликт/);assert.equal(read(cwd,'a.py'),'owner');assert.equal(read(root,'a.py'),'corrected');
  git(main,'switch','-qc','other');assert.throws(()=>approve(fixed),/ветка/);
});
test('Git refusal leaves main clean and the same reviewed branch retryable',t=>{
  const {cwd,main}=fixture(t),files=['project/a.py'],id=randomUUID();
  const {root,tree}=prepareTree(cwd,id,files);write(root,'a.py','reviewed');
  const hash=reviewTree(cwd,tree,files).tree;
  const lock=path.join(main,'.git','index.lock');fs.writeFileSync(lock,'fixture lock',{flag:'wx'});
  assert.throws(()=>acceptTree(cwd,tree,files,hash,id),/index.lock/);
  assert.equal(fs.readFileSync(lock,'utf8'),'fixture lock');fs.unlinkSync(lock);
  assert(!fs.existsSync(path.join(main,'.git','MERGE_HEAD')));assert.equal(read(cwd,'a.py'),'original');
  assert.equal(git(main,'status','--porcelain'),'');assert.equal(git(path.join(root,'project'),'rev-parse','HEAD'),tree.base);
  acceptTree(cwd,tree,files,hash,id);assert.equal(read(cwd,'a.py'),'reviewed');
});
test('an unrecognized ignored artifact prevents retirement, and a dirty proposal is never deleted',t=>{
  const {cwd,main}=fixture(t),files=['project/a.py'];
  fs.writeFileSync(path.join(main,'.gitignore'),'*.raw\n');git(main,'add','.gitignore');git(main,'commit','-qm','ignore');
  const {root,tree}=prepareTree(cwd,randomUUID(),files);write(root,'evidence.raw','keep');assert.equal(retireTree(cwd,tree),false);
  write(root,'a.py','draft');assert.throws(()=>retireTree(cwd,tree),/незакоммиченные/);assert.equal(read(root,'evidence.raw'),'keep');assert.equal(read(root,'a.py'),'draft');
});
test('rework inherits only the matching tree, not an unrelated writable file; shell refuses shared Git writes',t=>{
  const {cwd}=fixture(t),files=['project/a.py'];const {root,tree}=prepareTree(cwd,randomUUID(),files);
  write(root,'a.py','not ready');assert.throws(()=>prepareTree(cwd,randomUUID(),['project/b.py'],tree),/границами/);
  const fix=prepareTree(cwd,randomUUID(),files,tree);assert.equal(read(fix.root,'a.py'),'not ready');assert.equal(read(cwd,'a.py'),'original');
  assert.match(treeShellReason('cd "D:/project/worktrees/job" && ls','D:/project','D:/project/worktrees/job'),/без cd/);
  assert.match(treeShellReason('ls D:/project/scratch','D:/project','D:/project/worktrees/job'),/за границей/);
  assert.match(treeShellReason('git stash',cwd,root),/только.*чтения/);
  assert.match(treeShellReason('GIT_INDEX_FILE=tmp git status',cwd,root),/индекс/);
  for(const command of ['git commit -m test','git -C project switch main','git worktree add foo','cd ../other','git push','cd '+cwd+'/project'])assert(treeShellIssue(command,cwd,root),command);
  for(const command of ['git status','git -C project status','git diff','project/.venv/Scripts/python.exe -m pytest'])assert(!treeShellIssue(command,cwd,root),command);
});
