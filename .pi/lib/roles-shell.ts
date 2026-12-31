// Developer-only preflight for common destructive shell operations. This is not
// an OS sandbox: it cannot inspect arbitrary programs run by a test command.
import * as fs from 'node:fs';
import * as path from 'node:path';

export const blockNames={
  rootSearch:'поиск от корня файловой системы или диска запрещён; ищи в project/... или от . в рабочей копии',
  delete:'удаление вне безопасной очистки',
  replace:'подмена или запись файлов через shell',
  indirect:'опасное косвенное выполнение',
} as const;
type Block=keyof typeof blockNames;
export function tempEnv(folder:string){
  const tmp=path.join(folder,'tmp');
  fs.mkdirSync(tmp,{mode:0o700}); // unique job folder, never adopt a pre-existing directory
  return {TMP:tmp,TEMP:tmp,TMPDIR:tmp.split(path.sep).join('/'),PI_JOB_TMP:tmp.split(path.sep).join('/')};
}

// Permit only one literal leaf of this job, without globbing, intervening
// directories, command substitutions, redirection or a mutable path prefix.
function tempLeaf(arg:string,folder:string,env:NodeJS.ProcessEnv){
  const dir=path.join(folder,'tmp');
  if(env.PI_JOB_TMP!==dir.split(path.sep).join('/'))return false;
  const m=/^"\$(?:PI_JOB_TMP|\{PI_JOB_TMP\})\/([\w.-]+)"$/.exec(arg);
  if(!m)return false;
  const name=m[1];
  if(!/^[\w.-]+$/.test(name)||name.endsWith('.')||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name))return false;
  try{
    if(!fs.lstatSync(dir).isDirectory()||fs.realpathSync(dir)!==dir)return false;
    const st=fs.lstatSync(path.join(dir,name),{throwIfNoEntry:false});
    return !st||st.isFile()&&st.nlink===1;
  }catch{return false;}
}

export function searchRoot(value:unknown){
  if(typeof value!=='string')return false;
  const p=value.replaceAll('\\','/').replace(/\/+$/,'');
  return value.length>0&&(!p||/^(?:[a-z]:|\/[a-z]|\/mnt\/[a-z])$/i.test(p));
}
function globalSearch(raw:string){
  // Examine operands, not the pattern in `grep / src` or `find . -path /`.
  for(const m of raw.matchAll(/(?:^|[\s;&|(`"'])(?:[\w.:/\\-]+[/\\])?(find|rg|grep|egrep|fgrep|get-childitem|gci)(?:\.exe)?[ \t]+([^;&|`\r\n)]*)/gi)){
    const op=m[1].toLowerCase(),args=(m[2].match(/"[^"]*"|'[^']*'|[^\s]+/g)??[]).map(x=>x.replace(/['"]/g,''));
    let pattern=op!=='find'&&!['gci','get-childitem'].includes(op),skip=false;
    for(const arg of args){
      if(skip){skip=false;continue;}
      if(op==='find'&&arg.startsWith('-')&&!/^-(?:[HLP]|O\d+|-)$/.test(arg))break;
      if(arg==='--files')pattern=false;
      if(arg.startsWith('-')){
        if(/^(?:-e|--regexp|-f|--file)$/.test(arg)){pattern=false;skip=true;}
        if(/^(?:-g|--glob|-t|--type|-A|-B|-C|-m|--max-depth)$/.test(arg))skip=true;
        continue;
      }
      if(pattern){pattern=false;continue;}
      if(searchRoot(arg))return true;
    }
  }
  return false;
}
export function developerShellIssue(command:string,folder:string,env:NodeJS.ProcessEnv=process.env):Block|undefined{
  const raw=command.trim().replace(/\\\r?\n/g,'');
  // No command can precede these exceptions, including a variable assignment.
  const single=raw.match(/^(?:rm(?:[ \t]+-f)?(?:[ \t]+--)?|cp(?:[ \t]+--)?[ \t]+[\w./:+][\w./:+-]*)[ \t]+("[^"\r\n]+")$/);
  if(single&&tempLeaf(single[1],folder,env))return;
  if(globalSearch(raw.replace(/^(\s*(?:rg|grep|git grep)\s+(?:-\w+\s+)*)(?:"[^"$`]*"|'[^']*')(?=\s|$)/,'$1PATTERN')))return 'rootSearch';
  // Ordinary literal search patterns are data, not commands. Keep expansions
  // and compound commands visible to the checks below.
  if(/^(?:rg|grep|git[ \t]+grep)[ \t]/.test(raw)&&!/[\r\n;&|`<>$()]|--pre\b/.test(raw))return;
  const flat=raw.replace(/["']/g,'');
  const del=/(?:^|[\s;&|(`,\/\\])(?:rm|rmdir|rd|del|erase|remove-item|ri|unlink|shred)(?:\.exe)?(?:[\s,;|)]|$)|(?:^|\s)-delete\b|\b(?:rmtree|removedirs|unlink|unlinkSync|rmdirSync|rmSync|removeSync)\s*\(|\b(?:os|fs|shutil)\.(?:remove|rm|rmdir)\s*\(|\b(?:file|directory)\]::delete\s*\(|\bgit\s+(?:clean|rm)\b/i;
  if(del.test(flat)||del.test(flat.replace(/\\([a-zA-Z-])/g,'$1'))||/\b(?:rm|rd|del)\/(?:s|q|f)\b/i.test(flat))return 'delete';
  if(/\b(?:invoke-expression|iex|encodedcommand)\b|(?:^|\s)(?:powershell|pwsh)(?:\.exe)?\s+[^\r\n]*-(?:enc|encodedcommand)\b|\b(?:eval|exec)\s*\(\s*(?:base64|decode|compile)\b/i.test(flat))return 'indirect';
  if(/(?:^|[\s;&|(`,\/\\])(?:cp|mv|(?<!import )copy|move|xcopy|robocopy|copy-item|move-item|rename-item|set-content|add-content|out-file|tee|tee-object|truncate|ln|dd|patch)(?:\.exe)?(?:[\s,;|)]|$)|\b(?:sed|perl)\s+[^\r\n;&|]*?(?:-[a-z]*i\b|--in-place)|\bgit\s+(?:restore|checkout|reset|apply|revert|switch)\b/i.test(flat))return 'replace';
  if(/\bfrom\s+shutil\s+import\b[^;\n]*\b(?:copy|move)\b/i.test(flat)||/\b(?:shutil\.(?:copy\w*|move)|os\.(?:replace|rename|truncate|link|symlink)|(?:write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|copyFile(?:Sync)?|renameSync|copyfile|copy2))\s*\(|\.(?:rename|symlink_to|hardlink_to)\s*\(|\b(?:file|directory)\]::(?:write\w*|copy|move|replace)\s*\(/i.test(flat))return 'replace';
  if(/\bopen\s*\([^;\n]*?,\s*(?:mode\s*=\s*)?["'][rwaxb+t]*[wax+][rwaxb+t]*["']|\bos\.open\s*\([^;\n]*\bO_(?:WRONLY|RDWR|TRUNC|CREAT)\b/i.test(raw))return 'replace';
  // Quoted comparisons ('python -c ...') are not output redirection. Keep
  // nested shell strings and explicit PowerShell redirections in scope.
  const shell=/\b(?:bash|sh|powershell|cmd|pwsh|eval)(?:\.exe)?\s/i.test(raw)?raw:raw.replace(/'[^']*'|"(?:\\.|[^"$`\\])*"/g,'');
  if(/>/.test(shell.replace(/(?:\d?>&\d+|(?:&|\d+)?>>?\s*\/dev\/null)(?=\s|[;&|]|$)/g,'')))return 'replace';
}
