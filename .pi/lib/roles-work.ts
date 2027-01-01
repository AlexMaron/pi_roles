// Roles owns the brief and the provenance of diagnostic receipts.
import * as fs from 'node:fs';
import * as path from 'node:path';
import {createHash} from 'node:crypto';

const contract=`Не меняй формальный план. Единица выдачи — один инженерный контракт, не вся фича и не весь критерий плана. До выдачи выдели переходы данных и побочные эффекты, их входы, выходы и зависимости. Для каждой пары A → B спроси: можно ли на синтетическом входе отличить правильный результат A от ошибочного, пока B ещё не подключён? Если да, выдели A с регрессиями в отдельный бриф, а B поручай после приёмки A. Повтори до простого результата. Общий файл или одна конечная цель не делают этапы неделимыми. Не дроби сценарии одного контракта и не отделяй его тесты.
Например, не поручай разом запись резерва, распознавание исхода, проверку набора резервов, подключение ко входу и сквозную проверку перезапуска. Выдели только реально недостающие части. Для каждого готового шага назови его интерфейс, уже существующие зависимости и что пока НЕ подключать. Не передавай весь план. В брифе: ID, один результат, точки входа, контракт данных и инварианты, последовательность, что не менять, таблица вход → ожидаемый эффект/запрет и наблюдаемое доказательство. Укажи criteria (проверяемые условия), files (включая тесты), testCommand из корня для финальной проверки. Перед выдачей проверь границу: если часть criteria можно принять до реализации остальных независимых контрактов — сузь бриф, файлы и критерии до первого шага. Не выдумывай команду: возьми подтверждённый запуск в этом окружении или проверь интерпретатор, зависимости и пути. Для AFK на Windows см. раздел «Команда pytest» в project/PI_ROLES.md. Нет входных данных — сначала прочти конкретные исходники.`;
const legacy=`Только если задачу нельзя разделить на независимо проверяемые части и поручить Qwen, объясни в indivisible единый инвариант и почему разделение не работает. Только тогда Junior/Middle на Sol 6.2. Неудача, размер, срочность, лимит или недоступность Qwen сами по себе не основание.
Параллельная выдача приоритетна. Перед каждой выдачей, включая доработку, и после разбора каждого отчёта активно ищи вторую готовую часть текущей разрешённой задачи. Не останавливай поиск на первой: проверь и соседние ветви, не зависящие от её результата. Сверь контракты, изменяемые файлы (включая тесты), зависимости чтения и общие ресурсы с уже выданной работой. Если готовы две независимые части и оба места свободны, подготовь оба брифа до первой выдачи. В том же ходе обязательно вызови roles_dispatch дважды последовательно: первая выдача с keepWorking:true, после подтверждения запуска — вторая с другой темой и без keepWorking. Не жди первого отчёта. Если один Qwen ещё работает, после приёмки или возврата другого сразу выдай на освободившееся место готовую независимую часть, не дожидаясь соседа. Не более двух Qwen. Общие изменяемые файлы, зависимость от незавершённых правок, конфликт тестовых данных, ресурса или неизвестные границы — последовательно. Не запускай зависимый шаг до приёмки. Если оба места свободны, но пары нет, укажи в soloReason конкретную рассмотренную часть и её зависимость либо почему остался один контракт. Не выдумывай работу, не расширяй цель и не опрашивай статус. Не меняй политику Sol ради параллелизма.`;
const acceptance=`Приёмка каждого шага: сверь итоговые файлы и фактические вызовы с брифом, проверь отсутствие лишних изменений. Для каждого требования найди тест, который упал бы на неверном поведении. Проверь отрицательные случаи, порядок побочных эффектов, реальные границы моков, неослабленные старые проверки, пропуски и дубли имён. Проверь команду, вывод и успешное завершение ПОСЛЕ последней правки. Прочитай итоговые реализации и тесты, не ограничивайся grep. Сводка Pi показывает порядок действий, не вердикт. При расхождении, пробеле или подозрительной shell-операции сверь адресно соответствующие вызовы и результаты в session.jsonl по toolCallId, не ищи только зелёные строки. Не засчитывай неподтверждённое. Возвращай на доработку только необходимую реализацию. Если она отвергнута, не наследуй её дерево: freshTree:true при смене подхода с сохранением темы. После сборки нужны общая регрессия и интеграционный сценарий исходного критерия; локальные успехи не заменяют целое.`;

export const SLICE_POLICY=`Обычная разработка: локальный Qwen по умолчанию, включая простые задачи, интеграцию и исправления. Каждый шаг — чистая сессия. ${contract}\n${legacy}\n${acceptance}`;
export const PROFILE_POLICY=`${contract}\nСначала разбери отчёт и проверь, мешает ли дефект исходному результату или только выбранному способу. Не дорабатывай ненужный механизм ради его тестов. Сквозной шаг важнее загрузки мест. Нужную доработку ставь перед новой работой из запаса. Перед выдачей учитывай коррекцию судьи; оспоренный бриф сними, а не переименовывай. При наличии строки «Запас брифов» и занятом пуле рассмотри независимые готовые ветви для запаса до одной смены. Не откладывай ради запаса доступный сквозной шаг или разбор отчёта. Продолжай с keepWorking:true только ради конкретной работы. Сохраняй полные брифы по одному через roles_dispatch queue:prepare с taskId, до последнего keepWorking:true. Это не запуск. Перед queue:launch сверь актуальность брифа, готовность и ресурсы. Разные темы, непересекающиеся файлы с тестами. Зависимость от незавершённых изменений, конфликт ресурсов или неизвестная граница — последовательно. Если готовых независимых частей меньше — не выдумывай работу. При полном запасе, исчерпании готовых частей или ожидающем доставки отчёте прекрати поиск и заверши ход. Не занимай оркестратора исследованием ради заполнения времени. Читай только до однозначного брифа: результат, точки входа, границы, проверка. Глубокий анализ исходников, зависимостей, данных и выбор технического решения выполняет Developer. Это не ослабляет проверку полученного результата.\n${acceptance}`;

export const PARALLEL_REVIEW='Если C требует A и B, ожидание C не объясняет простой: пока выполняется A, проверь саму B и её ещё не готовые входы. Можно ли независимо реализовать и проверить B на фикстуре? Если да — выдай B сейчас. Не придумывай работу и не расширяй задачу.';
export const SOLO_FORMAT='По строке на соседнюю ветвь: вход | ветвь | какой результат ещё нужен | почему не проверить отдельно; либо файлы / ресурс / доступ вместо вход (назови конкретный конфликт и его основание). Если ветвей нет: остаток | единственный контракт | что уже выполнено или вне задачи. Не перечисляй только будущую интеграцию.';
// A structural check, not a semantic judge. Rejecting an explanation must never
// prevent the actual assignment from starting or require a duplicate dispatch.
export function explainsReserve(text:string){
  const lines=text.trim().split(/\r?\n/);
  return lines.every(line=>/^запас\s*\|/.test(line)&&!/(?:мест[ао]?|слот\S*|пул\S*|исполнител\S*|developer)\s+занят|занят\S*\s+(?:оба |все )?(?:мест|слот|пул|исполнител|developer)/iu.test(line)&&explainsIdle(line.replace(/^запас/,line.split('|').length===3?'остаток':'вход')));
}
export function explainsIdle(text:string){
  if(!text.trim())return false;
  const rows=text.trim().split(/\r?\n/);
  return rows.every(row=>{
    const [kind,...parts]=row.split('|').map(s=>s.trim());
    if(kind==='остаток'){
      if(rows.length!==1||parts.length!==2)return false;
    }else if(!['вход','файлы','ресурс','доступ'].includes(kind)||parts.length!==3)return false;
    const normalized=parts.map(s=>s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim());
    return new Set(normalized).size===parts.length&&normalized.every(s=>s&&!/^(нет|нет пары|нет задач|не знаю|нет причин|n a|только интеграция|зависимость|неизвестно)$/.test(s));
  });
}

export type Slice = {files?:string[]; testCommand?:string; indivisible?:string; criteria?:string[]};
// Canonicalise existing parents too: two names through a junction may denote one new file.
function fileKey(cwd:string, name:string){
  if(typeof name!=='string'||!name.trim()||/[\x00-\x1f*?<>|]/.test(name))throw Error('Укажи конкретные файлы без масок.');
  const root=fs.realpathSync(cwd), absolute=path.resolve(root,name.replaceAll('\\','/'));
  const lexical=path.relative(root,absolute);
  if(!lexical||lexical==='..'||lexical.startsWith('..'+path.sep)||path.isAbsolute(lexical))throw Error('files: путь вне проекта.');
  let parent=absolute;
  while(parent!==root&&!fs.lstatSync(parent,{throwIfNoEntry:false}))parent=path.dirname(parent);
  const real=path.resolve(fs.realpathSync(parent),path.relative(parent,absolute));
  const rel=path.relative(root,real);
  if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||fs.statSync(real,{throwIfNoEntry:false})?.isDirectory())throw Error('files: нужны файлы внутри проекта.');
  return rel.split(path.sep).join('/').toLowerCase();
}
export function inSlice(cwd:string,files:string[],file:string){
  try{const target=fileKey(cwd,file);return files.some(f=>fileKey(cwd,f)===target);}
  catch{return false;}
}
export function sliceInput(cwd:string,input:Slice):Slice {
  const {files,testCommand,indivisible,criteria}=input;
  if(criteria!==undefined&&(!Array.isArray(criteria)||!criteria.length||criteria.some(x=>typeof x!=='string'||!x.trim())))throw Error('Нужны проверяемые критерии.');
  for(const text of [testCommand,indivisible])if(text!==undefined&&(typeof text!=='string'||!text.trim()||text.includes('\0')))throw Error('Нужна непустая команда или причина неделимости.');
  if(indivisible&&/^(true|false|yes|no|да|нет|sol|junior|middle|1|0)$/i.test(indivisible.trim()))throw Error('Объясни причину неделимости, а не флаг маршрута.');
  if(files!==undefined&&(!Array.isArray(files)||!files.length))throw Error('files: укажи файлы либо опусти поле для последовательной работы.');
  files?.forEach(f=>fileKey(cwd,f));
  return {files:files?.slice(),criteria:criteria?.map(x=>x.trim()),testCommand:testCommand?.trim(),indivisible:indivisible?.trim()};
}
// Only the bare Windows AFK invocation is ambiguous (WindowsApps alias on this host).
export function checkAfkCommand(slice:Slice,platform=process.platform,searchPath=process.env.PATH??''){
  const command=slice.testCommand?.trim();
  if(platform!=='win32'||!command||!/^python(?:\.exe)?\s+-m\s+pytest(?:\s|$)/i.test(command))return;
  if([command,...(slice.files??[])].some(x=>/(?:^|[\s/"'])project\/scripts\/afk\//i.test(x.replaceAll('\\','/')))){
    const python=searchPath.split(path.delimiter).filter(Boolean).map(dir=>path.join(dir,'python.exe'))
      .find(file=>{try{return !!fs.lstatSync(file,{throwIfNoEntry:false});}catch{return false;}});
    if(python&&/[/\\]WindowsApps[/\\]python\.exe$/i.test(python))throw Error('AFK: python -m pytest ведёт в WindowsApps. Укажи проверенный путь к интерпретатору и pytest из project/PI_ROLES.md, раздел «Команда pytest».');
  }
}
export class WorkConflict extends Error {}
export function checkParallel(cwd:string,next:Slice & {topic?:string},active:(Slice & {topic?:string;split?:boolean;mode?:string})[],profiled=false){
  if(!active.length)return;
  if(!profiled&&(active.length>=2||next.indivisible||active.some(j=>j.indivisible)))throw new WorkConflict('Последовательно: максимум два независимых Qwen с разными темами и известными файлами.');
  const occupied=new Set<string>();
  for(const peer of active){
    if(!peer.split||peer.indivisible&&!peer.mode||!next.topic||!peer.topic||next.topic===peer.topic||!next.files?.length||!peer.files?.length)throw new WorkConflict('Последовательно: для параллельной работы нужны разные темы и известные файлы. Это конфликт выдачи, не результат разработки. Не повторяй без изменения условий.');
    for(const f of peer.files)occupied.add(fileKey(cwd,f));
  }
  if(next.files?.some(f=>occupied.has(fileKey(cwd,f))))throw new WorkConflict('Пересечение файлов Developer: дождись завершения первой работы.');
}
export function sliceBrief(s:Slice){
  return [s.criteria&&'Приёмка: '+s.criteria.join('; '),s.files&&'Менять только эти файлы: '+s.files.join(', '),s.testCommand&&'Финальная проверка из корня после последней правки (выполни дословно):\n'+s.testCommand,
    'Проверь каждый критерий, включая отказ и побочные эффекты. Не ослабляй тесты. Правки только edit/write. Не меняй окружение и зависимости без явного поручения, не очищай чужие файлы. Если границ не хватает, сообщи конкретный пробел. В отчёте: файлы, критерий → тест, фактический итог, ограничения.'].filter(Boolean).join('\n');
}

const digest=(s:string)=>createHash('sha256').update(s.trim()).digest('hex');
// Only a literal cd to this exact absolute root. Do not resolve aliases, expand
// variables, strip wrappers, split pipelines, or otherwise reinterpret the test.
function afterRoot(command:string,cwd:string){
  const match=/^cd[ \t]+(?:--[ \t]+)?(?:"([^"$`\\\r\n]+)"|'([^'\r\n]+)'|([^\s"'`$\\;&|<>()*?{}\[\]~!#]+))[ \t]*&&[ \t]+([^\r\n].*)$/s.exec(command.trim());
  if(!match)return;
  const target=match[1]??match[2]??match[3];
  const root=cwd.split(path.sep).join('/');
  if(path.isAbsolute(target)&&(target===root||target===root+'/'))return match[4];
}
// Hints about possible effects, never a claim that a particular branch ran.
const effects:[string,RegExp][]=[
  ['cp',/(?:^|[\s;&|])(?:cp|copy|copy-item)\s/i],
  ['mv',/(?:^|[\s;&|])(?:mv|move|move-item)\s/i],
  ['rm -rf',/(?:^|[\s;&|])rm\s+-(?:[\w-]*r[\w-]*f|[\w-]*f[\w-]*r)\b/i],
  ['удаление',/(?:^|[\s;&|])(?:rm|rmdir|del|remove-item)\s|\b(?:unlink|rmtree|remove)\s*\(/i],
  ['запись',/(?:^|[^>&])>>?\s*(?![&>\s])[^&>\s]|\b(?:tee|set-content|out-file)\s|\bsed\s+-\w*i|\b(?:write_text|write_bytes|writeFileSync|write|copyfile|copy2)\s*\(|\bopen\([^\n]*,\s*['"][wax]/i],
  ['зависимости',/\b(?:pip3?|npm|pnpm|yarn|uv)\s+(?:install|uninstall|add|remove|sync)\b/i],
  ['git: изменение',/\bgit\s+(?:checkout|reset|restore|clean|switch|commit|apply)\b/i]
];
function shellFact(command:string,cwd:string){
  const rest=afterRoot(command,cwd);
  const flags=effects.filter(([,pattern])=>pattern.test(command)).map(([name])=>name);
  return {commandHash:digest(command),...(rest?{rootCommandHash:digest(rest),rootHash:digest(cwd.split(path.sep).join('/'))}:{}),flags,
    ...(/\b(?:pytest|unittest|node\s+--test)\b/.test(command)?{testLike:true}:{})};
}
// PTY journals intentionally omit raw commands, source and tool output.
export function toolFact(call:any,cwd=process.cwd()){
  const a=call.arguments;
  return {type:'toolCall',id:call.id,name:call.name,...(call.name==='bash'&&typeof a?.command==='string'?shellFact(a.command,cwd):{}),
    ...(['write','edit'].includes(call.name)&&typeof a?.path==='string'?{file:a.path}:{})};
}
export function testCounts(content:any){
  if(!Array.isArray(content))return '';
  const tail=content.filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text.slice(-1200)).join('\n').slice(-1200);
  return (tail.match(/\b(?:\d+ (?:passed|failed|skipped|errors?|deselected|xfailed)|Ran \d+ tests?|(?:pass|fail|skipped) \d+)\b/gi)||[]).slice(-6).join(', ');
}
export function resultFact(content:any){
  const counts=testCounts(content);
  const text=Array.isArray(content)?content.filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n'):'';
  const code=text.match(/(?:Command exited with code|exit code)\s+(-?\d+)\s*$/im)?.[1];
  const failed=/\b[1-9]\d* (?:failed|errors?)\b|\bfail [1-9]\d*\b/i.test(counts)||/^(?:FAILED(?:\s+\(|\s*$)|FAIL:|ERROR:|[✖ℹ] fail [1-9])/m.test(text);
  const diagnostic=/(?:cannot stat|No such file or directory|command not found|Permission denied|Traceback \(most recent call last\)|^fatal:)/im.test(text);
  return {counts,...(code?{code:Number(code)}:{}),...(failed?{failed:true}:{}),...(diagnostic?{diagnostic:true}:{})};
}
export function workEvidence(cwd:string,job:Slice,blocked:ReadonlyMap<string,string>=new Map()){
  const calls=new Map<string,any>(),changes=new Set<string>(),actions:string[]=[];
  let status='',other=0,outside=false,stale=false,sequence=0,legacy=false;
  const rootHash=digest(cwd.split(path.sep).join('/'));
  const risks=new Set<string>(),errors:string[]=[],alerts:string[]=[];
  const brief=(list:string[],n:number)=>list.length<=n?list.join('; '):[...list.slice(0,2),`… ещё ${list.length-n} …`,...list.slice(2-n)].join('; ');
  const expected=job.testCommand?digest(job.testCommand):undefined;
  return {
    observe(m:any){
      if(m?.role==='assistant'&&Array.isArray(m.content))for(const c of m.content){
        if(c?.type==='toolCall'&&typeof c.id==='string'&&['edit','write','bash'].includes(c.name))calls.set(c.id,c.arguments?toolFact(c,cwd):c);
      }
      if(m?.role!=='toolResult'||!['write','edit','bash'].includes(m.toolName))return;
      const c=calls.get(m.toolCallId);calls.delete(m.toolCallId);
      const ok=m.isError===false,idx=++sequence;
      const id=String(m.toolCallId??'').replace(/[^\w-]/g,'').slice(0,12);
      const tag=`#${idx}`;
      if(!c||c.name!==m.toolName){
        actions.push(`${tag} ${m.toolName}: нет пары вызов/результат`);
        errors.push(`${tag} ${id} нет пары`);
        if(status)stale=true;
        return;
      }
      if(c.name==='bash'&&blocked.has(m.toolCallId)){
        actions.push(`${tag} bash: заблокировано до запуска`);return;
      }
      const result=m.content?resultFact(m.content):m;
      const fail=!ok||!!result.code;
      let action=`${tag} ${m.toolName}: ${fail?'ошибка':'успех'}`;
      if(c.name==='bash'){
        const match=!!expected&&(c.commandHash===expected||c.rootHash===rootHash&&c.rootCommandHash===expected);
        if(!Array.isArray(c.flags))legacy=true;
        const counts=typeof result.counts==='string'?result.counts:'';
        const failed=result.failed||/\b[1-9]\d* (?:failed|errors?)\b/i.test(counts);
        const flags=effects.map(([name])=>name).filter(name=>Array.isArray(c.flags)&&c.flags.includes(name));
        if(flags.length){flags.forEach(name=>risks.add(name));alerts.push(`${tag} ${id} ${flags.join('/')}`);}
        if(match){
          stale=false;
          const via=c.commandHash===expected?'точно':'cd корня';
          action+=` [тесты, ${via}]`;
          status=(fail?'ошибка команды':failed||result.diagnostic?'противоречие: команда успешна, но вывод содержит ошибку':'команда завершилась успешно')+(counts?' ('+counts+')':'')+` ${tag} ${via}`;
        }else{
          other++;if(status)stale=true;
          if(c.testLike)action+=' [другой тест]';
          if(c.testLike&&counts)action+=' '+counts;
        }
        if(!fail&&(failed||result.diagnostic))action+=' ⚠ ошибка в выводе';
        if(failed||result.diagnostic)errors.push(`${tag} ${id} ${failed?(counts||'падение тестов'):'диагностика ошибки'}${!fail?' при успехе shell':''}`);
        if(!match&&!fail&&!failed&&!result.diagnostic&&!c.testLike&&!flags.length)return;
      }else if(ok){
        if(status)stale=true;
        try{const file=fileKey(cwd,c.file);changes.add(file);action+=' '+path.basename(file).slice(-80);}catch{outside=true;}
        if(job.files&&!inSlice(cwd,job.files,c.file))outside=true;
      }
      if(fail)errors.push(`${tag} ${id} ${m.toolName}: ошибка${Number.isInteger(result.code)?' (exit '+result.code+')':''}`);
      actions.push(action);
    },
    summary(){
      return [brief(actions,12)||'нет правок или выделенных проверок',changes.size?'правки: '+[...changes].join(', ').slice(0,900):'',outside?'проверь выход за границы файлов':'',
        expected?'проверка: '+(stale?'устарела — после неё были правки или другие команды':status||'нет результата заданной команды'):'нет сопоставленной команды тестов',
        calls.size?'нет результатов для части вызовов':'',other?'прочих bash: '+other:'',
        legacy?'старый журнал без анализа shell: сверь вызовы':'',
        errors.length?'ошибки/сигналы (#, начало toolCallId): '+brief(errors,6):'',
        alerts.length?'возможные действия shell ('+[...risks].join(', ')+'); сверь по toolCallId: '+brief(alerts,6):''].filter(Boolean).join(' · ');
    }
  };
}
export const PRIMARY_WORK='Выполняй исходное поручение и критерий. Не подменяй результат предварительными проверками. Для отдельной диагностики нужен доставленный отчёт Developer: что делал, что наблюдал и какой обязательный результат не получен. Проверки безопасности и полномочий сохраняются.';
export function jobHeading(text:string,id:string){
  const parts=text.trimStart().split(/\r?\n/,1)[0].replace(/[*`]/g,'').trim().split(/\s+·\s+/);
  return parts.length===3 && parts[1]===id && /^(done|blocked|no_gain)$/i.test(parts[2])?parts[2].toLowerCase():undefined;
}
export function reportedObstacle(report:string){
  if(!/^(blocked|no_gain)\n/i.test(report))return;
  const lines=report.split('\n');
  function get(field:string){
    const rows=lines.filter(s=>s.startsWith(field+': '));
    return rows.length===1?rows[0].slice(field.length+2).trim():'';
  }
  const action=get('Делал'),observed=get('Наблюдал'),missing=get('Не получен');
  if([action,observed,missing].every(x=>x.length>0&&x.length<=400))return {action,observed,missing};
}
export function requireDiagnostic(ref:unknown,branch:readonly any[],since:number,completion='goal-guard-roles.completion'){
  const row=branch.find(e=>e.id===ref && e.type==='custom_message' && e.customType===completion);
  const d=row?.details;
  if(typeof ref==='string' && ref && d?.jobIds?.length===1 && Number.isFinite(d.jobCreatedAt) && d.jobCreatedAt>=since){
    const parts=String(row.content??'').split('\nотчёт (статус не указан)\n');
    const status=parts.length===2 && jobHeading(parts[1],d.jobIds[0]);
    const o=d.obstacle??(status&&reportedObstacle(status+'\n'+parts[1]));
    if(o&&[o.action,o.observed,o.missing].every(x=>typeof x==='string'&&x.trim()&&x.length<=400))return d.jobIds[0];
  }
  throw Error('Нет отчёта Developer об этом препятствии.');
}
export function selectedAssignment(row:any){
  if(!row||!['saved-record','standard'].includes(row.kind))throw Error('Нужен тип задания saved-record или standard.');
  const saved=row.kind==='saved-record';
  const lines=[['object','Объект'],['source','Источник'],['action','Действие'],['artifact','Артефакт'],['limits','Границы']].map(([key,title])=>{
    const v=row[key];
    if(typeof v!=='string'||!v.trim()||v.length>1000||/[\x00-\x1f\x7f]/.test(v))throw Error(`Некорректное поле ${key}`);
    return `${title}: ${v.trim()}`;
  });
  if(saved)lines.push('Только указанная сохранённая запись. Не использовать устройство.');
  return {saved,source:row.source.trim(),brief:lines.join('\n')};
}
