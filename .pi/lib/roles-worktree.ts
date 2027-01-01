import * as fs from 'node:fs';
import * as path from 'node:path';
import {execFileSync} from 'node:child_process';

// A worktree is an isolated checkout, not an OS security boundary. The parent
// owns Git operations; the worker owns only the declared project files.
export type Tree={id:string;repo:string;base:string;target:string;pythonSource?:string};
type Policy=Pick<Tree,'repo'|'pythonSource'>;
const oid=/^[0-9a-f]{40,64}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const same=(a:string,b:string)=>path.relative(a,b)==='';
function regularDir(dir:string){
  if(!fs.lstatSync(dir).isDirectory()||!same(fs.realpathSync(dir),dir))throw Error(`Roles: небезопасный каталог ${dir}`);
  return dir;
}
function mkdir(dir:string){if(!fs.existsSync(dir))fs.mkdirSync(dir);return regularDir(dir);}
function git(dir:string,...args:string[]){
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_LITERAL_PATHSPECS:'1'} as NodeJS.ProcessEnv;
  for(const key of Object.keys(env))if(/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|NAMESPACE)$/i.test(key))delete env[key];
  return execFileSync('git',['-C',dir,...args],{encoding:'utf8',windowsHide:true,env,stdio:['ignore','pipe','pipe'],maxBuffer:16*1024*1024}).trimEnd();
}
function clean(dir:string){if(git(dir,'status','--porcelain','-uall'))throw Error(`Roles: есть незакоммиченные изменения в ${dir}. Не сбрасывай их.`);}
function branch(dir:string){return git(dir,'symbolic-ref','--short','HEAD');}
function head(dir:string){return git(dir,'rev-parse','HEAD');}
const split=(s:string)=>s.split('\0').filter(Boolean);
function safe(p:string){return typeof p==='string'&&p.split('/').every(x=>!!x&&!/[\x00-\x1f:*?<>|\\]|[ .]$/.test(x)&&!/^\.(git|venv)$/i.test(x));}
export function treePolicy(cwd:string):Policy|undefined{
  const file=path.join(cwd,'.pi','roles-worktree.json');
  const st=fs.lstatSync(file,{throwIfNoEntry:false});if(!st)return;
  if(!st.isFile()||st.nlink!==1)throw Error('Неверный путь roles-worktree.json');
  const {repo,pythonSource}=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!safe(repo)||repo.includes('/')||repo==='worktrees'||pythonSource!==undefined&&!safe(pythonSource))throw Error('Неверный roles-worktree.json');
  return {repo,pythonSource};
}
export function treeRoot(cwd:string,t:Tree){
  if(!uuid.test(t.id)||!safe(t.repo)||t.repo.includes('/')||!oid.test(t.base))throw Error('Неверная запись worktree');
  return path.join(cwd,'worktrees',t.id);
}
export function scope(t:Policy,files?:string[]){
  if(!files?.length)throw Error('Для worktree укажи files, включая тесты.');
  return files.map(f=>{
    const name=f.replaceAll('\\','/');
    if(!safe(name)||!name.startsWith(t.repo+'/'))throw Error(`Только относительные пути ${t.repo}/… в files.`);
    return name.slice(t.repo.length+1);
  });
}
function repo(cwd:string,t:Policy){
  const main=regularDir(path.join(cwd,t.repo));
  if(!same(git(main,'rev-parse','--show-toplevel'),main))throw Error('Roles: ожидался отдельный Git-репозиторий.');
  return main;
}
// Only the configured repository, no subject lines, paths of changed files,
// remotes or author information. Never refresh the main index during a wake.
export function resumeGitFact(cwd:string){
  const conf=treePolicy(cwd);if(!conf)return;
  const main=repo(cwd,conf);
  const last=git(main,'--no-optional-locks','log','-1','--format=%H %cI');
  const dirty=!!git(main,'--no-optional-locks','status','--porcelain','-uall');
  return `Git ${conf.repo}/: git log -1 (HEAD, время коммита) ${last}; git status: ${dirty?'есть незакоммиченные изменения':'рабочая копия чистая'}.`;
}
function verify(cwd:string,t:Tree){
  const conf=treePolicy(cwd);
  if(!conf||conf.repo!==t.repo||conf.pythonSource!==t.pythonSource)throw Error('Настройки worktree изменились.');
  const main=repo(cwd,t),dir=regularDir(path.join(regularDir(treeRoot(cwd,t)),t.repo));
  if(branch(main)!==t.target||branch(dir)!=='roles/'+t.id||!same(git(dir,'rev-parse','--show-toplevel'),dir)||
    !same(git(main,'rev-parse','--path-format=absolute','--git-common-dir'),git(dir,'rev-parse','--path-format=absolute','--git-common-dir')))throw Error('Изменена ветка или привязка worktree.');
  return {dir,main};
}
function checkedFiles(dir:string,files:string[]){
  for(const f of files){
    let p=dir;
    for(const part of f.split('/')){
      p=path.join(p,part);const s=fs.lstatSync(p,{throwIfNoEntry:false});if(!s)break;
      if(s.isSymbolicLink()||!same(fs.realpathSync(p),p)||(!s.isDirectory()&&(!s.isFile()||s.nlink!==1)))throw Error(`Небезопасный путь: ${f}`);
    }
    if(fs.lstatSync(path.join(dir,f),{throwIfNoEntry:false})?.isDirectory())throw Error(`Нужен файл: ${f}`);
  }
}
function changed(dir:string,t:Tree,files:string[]){
  if(head(dir)!==t.base)throw Error('HEAD Developer изменён; автоматическое применение исключено.');
  const rows=split(git(dir,'status','--porcelain=v1','--no-renames','-z','-uall')).map(r=>r.slice(3));
  for(const f of rows)if(!files.includes(f))throw Error(`За границами files: ${f}. Основная копия не изменена.`);
  checkedFiles(dir,files);return rows;
}
// Use the installed packages without linking the original checkout or its
// editable .pth into the new source tree. The tiny Windows launcher is local.
function python(main:string,dir:string,source?:string){
  if(!source)return {};
  const src=regularDir(path.join(dir,source));
  const env={PYTHONPATH:src,PYTHONDONTWRITEBYTECODE:'1'};
  if(process.platform!=='win32')return env;
  const original=regularDir(path.join(main,'.venv')),v=mkdir(path.join(dir,'.venv'));
  const bin=mkdir(path.join(v,'Scripts')),lib=mkdir(path.join(mkdir(path.join(v,'Lib')),'site-packages'));
  const pkgs=regularDir(path.join(original,'Lib','site-packages'));
  for(const [f,data] of [[path.join(v,'pyvenv.cfg'),fs.readFileSync(path.join(original,'pyvenv.cfg'))],[path.join(bin,'python.exe'),fs.readFileSync(path.join(original,'Scripts','python.exe'))],[path.join(lib,'roles.pth'),Buffer.from(src+'\n'+pkgs+'\n')]] as const){
    if(!fs.lstatSync(f,{throwIfNoEntry:false}))fs.writeFileSync(f,data,{flag:'wx'});
    else if(!fs.lstatSync(f).isFile()||!fs.readFileSync(f).equals(data))throw Error('Изменено окружение worktree.');
  }
  return {...env,VIRTUAL_ENV:v,PATH:bin+path.delimiter+process.env.PATH};
}
export function prepareTree(cwd:string,id:string,files?:string[],previous?:Tree,accepted=false){
  const conf=treePolicy(cwd);if(!conf){if(previous)throw Error('Worktree отключён во время продолжения.');return;}
  const names=scope(conf,files),main=repo(cwd,conf);checkedFiles(main,names);clean(main);
  const t:Tree={...conf,id:previous?.id??id,base:head(main),target:branch(main)};
  const root=treeRoot(cwd,t),dir=path.join(root,t.repo);
  if(previous){
    verify(cwd,previous);
    if(accepted){clean(dir);git(dir,'merge','--no-overwrite-ignore','--ff-only',t.base);}
    else {t.base=previous.base;changed(dir,t,names);}
  }else{
    mkdir(path.join(cwd,'worktrees'));fs.mkdirSync(root);
    git(main,'worktree','add','--quiet','-b','roles/'+id,dir,t.base);
  }
  verify(cwd,t);changed(dir,t,names);
  return {tree:t,root,env:python(main,dir,t.pythonSource)};
}
export function treeShellIssue(command:string,parent:string,actual:string){
  return !!treeShellReason(command,parent,actual);
}
export function treeShellReason(command:string,parent:string,actual:string){
  const flat=(s:string)=>s.toLowerCase().replaceAll('\\','/').replace(/["']/g,'');
  const shell=flat(command).replaceAll(flat(actual)+'/','');
  const root=flat(parent);
  for(const match of command.replace(/["']/g,'').matchAll(/(?:^|[\s;&|`(])(?:\S*[/\\])?git(?:\.exe)?\s+(?:-C\s+[^\s;&|]+\s+)*([^\s;&|]+)/gi)){
    if(!/^(?:status|show|log|diff|grep|ls-files|rev-parse|blame)$/.test(match[1])||/--(?:output|ext-diff|exec-path)\b/.test(command))return 'Git в рабочей копии доступен только для разрешённых операций чтения';
  }
  if(/(?:^|[\s;&|])(?:cd|pushd|set-location)\s+(?:\.\.(?:\/|\s|$)|\/|[a-z]:\/)/i.test(shell))return 'запрещён абсолютный переход или выход вверх; ты уже в корне рабочей копии, запускай команду от него без cd';
  if(/\bGIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)\b/i.test(shell))return 'нельзя переназначать рабочее дерево или индекс Git';
  if(/(?:^|[\s=/])\.\.\/\.\.\//.test(shell)||[root,root.replace(/^([a-z]):\//,'/$1/')].some(p=>shell.includes(p+'/')))return 'путь за границей рабочей копии; используй относительные пути от её корня. Если вход отсутствует, сообщи об этом';
}
export function checkWorkerTree(cwd:string,t:Tree,actual:string){
  if(!same(treeRoot(cwd,t),actual)||head(verify(cwd,t).dir)!==t.base)throw Error('Неверная рабочая копия Developer.');
}
export function reviewTree(cwd:string,t:Tree,files:string[]){
  const {dir}=verify(cwd,t),names=scope(t,files),rows=changed(dir,t,names);
  // A second review (including accept) sees deletions already staged by
  // the first review. Git rejects an absent path no longer in the index.
  const stage=rows.filter(f=>fs.existsSync(path.join(dir,f))||git(dir,'ls-files','--',f));
  if(stage.length)git(dir,'add','-A','--',...stage);
  const tree=git(dir,'write-tree');
  const paths=split(git(dir,'diff','--no-renames','--name-only','-z',t.base,tree));
  if(paths.some(p=>!names.includes(p)))throw Error('Индекс вне границ поручения.');
  return {tree,paths,stat:git(dir,'diff','--stat',t.base,tree)};
}
// Compare immutable objects in the shared Git database, not a moving HEAD or a staged worktree.
export function reviewGuide(t:Tree,tree:string,sessionFile:string){
  const diff=/^[a-zA-Z0-9_.-]+$/.test(t.repo)&&safe(t.repo)&&oid.test(t.base)&&oid.test(tree)
    ?`Из корня проекта: git -C ${t.repo} diff --no-ext-diff --no-textconv ${t.base} ${tree}\n`:'';
  return diff+'Дочитай нужный контекст в worktree. При расхождении или риске сверь вызов и результат по toolCallId в журнале сессии (может содержать другие поручения): '+JSON.stringify(sessionFile.split(path.sep).join('/'));
}
export type FileRemoval={from:string;to?:string};
export function acceptTree(cwd:string,t:Tree,files:string[],expected:string,job:string,checkRemovals?:(changes:FileRemoval[])=>void){
  if(!uuid.test(job)||!oid.test(expected))throw Error('Нужен идентификатор проверенного дерева.');
  const {dir,main}=verify(cwd,t);const {tree,paths}=reviewTree(cwd,t,files);
  if(tree!==expected)throw Error('После проверки изменился результат. Проверь заново.');
  clean(main);checkedFiles(main,paths);
  git(main,'merge-base','--is-ancestor',t.base,'HEAD');
  if(git(main,'diff','--name-only',t.base,'HEAD','--',...scope(t,files)))throw Error('Конфликт: файлы поручения изменились в основной ветке. Перенос отменён.');
  if(!paths.length)return {commit:head(main),empty:true};
  if(checkRemovals){
    // Derive the operation from the reviewed Git objects, never from the brief.
    const diff=split(git(dir,'diff','--find-renames','--diff-filter=DR','--name-status','-z',t.base,tree));
    const changes:FileRemoval[]=[];
    for(let i=0;i<diff.length;){
      const status=diff[i++],from=diff[i++],to=status.startsWith('R')?diff[i++]:undefined;
      if(!paths.includes(from)||(status!=='D'&&(!to||!paths.includes(to))))throw Error('Не удалось проверить перемещение файла.');
      changes.push({from:`${t.repo}/${from}`,...(to?{to:`${t.repo}/${to}`}:{})});
    }
    if(changes.length)checkRemovals(changes);
  }
  for(const f of paths)if(fs.existsSync(path.join(main,f))&&!git(main,'ls-files','--',f))throw Error(`Локальный файл уже существует: ${f}`);
  // Build the combined tree without changing either checkout. A directory/file
  // conflict or an unavailable merge driver must not leave MERGE_HEAD behind.
  const tip=head(main),message=`Roles: ${paths[0]} (${job})`;
  const rev=git(dir,'commit-tree',tree,'-p',t.base,'-m',message);
  let target=rev;
  if(tip!==t.base){
    const combined=git(main,'merge-tree','--write-tree',tip,rev);
    if(!oid.test(combined))throw Error('Git не подтвердил чистое слияние.');
    const delta=split(git(main,'diff','--no-renames','--name-only','-z',tip,combined));
    if(delta.length!==paths.length||delta.some(f=>!paths.includes(f))||git(main,'diff','--name-only',tree,combined,'--',...paths))throw Error('Слияние меняет проверенный результат.');
    target=git(main,'commit-tree',combined,'-p',tip,'-p',rev,'-m','Integrate '+message);
  }
  clean(main);
  if(head(main)!==tip||branch(main)!==t.target||head(dir)!==t.base||git(dir,'write-tree')!==tree||git(dir,'diff','--name-only'))throw Error('Состояние изменилось во время проверки.');
  git(main,'merge','--ff-only','--no-overwrite-ignore','--no-stat',target);
  git(dir,'update-ref','HEAD',rev,t.base);
  return {commit:target,empty:false};
}

// Never force removal: preserve rejected proposals and any unrecognized output.
// Retain the outer session cwd for Pi journal validation and history browsing.
export function retireTree(cwd:string,t:Tree){
  const {main,dir}=verify(cwd,t);clean(dir);
  git(main,'merge-base','--is-ancestor',head(dir),'HEAD');
  const ignored=split(git(dir,'ls-files','-z','--others','--ignored','--exclude-standard'));
  const generated=new Set(t.pythonSource?['.venv/pyvenv.cfg','.venv/Scripts/python.exe','.venv/Lib/site-packages/roles.pth']:[]);
  if(ignored.some(f=>!generated.has(f)&&!/(^|\/)__pycache__\/[^/]+\.pyc$|(^|\/)\.pytest_cache\/(?:v\/cache\/(?:nodeids|lastfailed|stepwise)|CACHEDIR.TAG|README.md|\.gitignore)$/.test(f)))return false;
  git(main,'worktree','remove',dir);
  git(main,'branch','-d','roles/'+t.id);return true;
}
