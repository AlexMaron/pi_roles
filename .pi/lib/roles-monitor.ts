import {createHash} from 'node:crypto';
import {statSync,writeFileSync,readFileSync,unlinkSync} from 'node:fs';
import {resolve} from 'node:path';
import type {TurnEndEvent} from '@earendil-works/pi-coding-agent';

const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const reads=new Set(['read','ls','find','grep','code_graph','mcp__cgc__find_code','mcp__cgc__analyze_code_relationships','bash','powershell']);
// Repeated denials can have different arguments. Preserve distinct diagnostics
// (notably test failures); never classify just on exit status or tool name.
function diagnostic(tool:string,content:unknown,args:any){
  const text=Array.isArray(content)?content.map(x=>x.text??'').join('\n').trim():'';
  if(!text)return digest([tool,args]);
  const cmd=/^(bash|powershell)$/.test(tool)?String(args?.command??'').trim().split(/\s+/)[0]:'';
  const msg=text.replace(/\x1b\[[0-9;]*m/g,'').replace(/\b(in |took )\d+(?:\.\d+)?s\b/g,'$1<s>');
  return digest([tool,cmd,msg]);
}
// Passive, per-call silence detection. No command text, polling or automatic abort.
export const QUIET_FILE='tool-quiet.json';
export function quietTools(folder:()=>string|undefined,ms=300_000){
  const active=new Map<string,ReturnType<typeof setTimeout>>();
  const silent=new Map<string,{at:number;tool:string}>();
  function publish(){
    const dir=folder();if(!dir)return;
    const file=resolve(dir,QUIET_FILE),first=silent.values().next().value;
    try{if(first)writeFileSync(file,JSON.stringify({...first,ms}),{mode:0o600});else unlinkSync(file);}catch{/* advisory only */}
  }
  function end(id:string){clearTimeout(active.get(id));active.delete(id);if(silent.delete(id))publish();}
  function start(id:string,tool='tool'){
    end(id);const dir=folder();if(!dir)return;
    const timer=setTimeout(()=>{
      if(folder()===dir){silent.set(id,{at:Date.now(),tool});publish();}
    },ms);timer.unref();active.set(id,timer);
  }
  return {start,update(id:string,tool?:string){if(active.has(id))start(id,tool);},end,clear(){for(const id of active.keys())end(id);}};
}
export function quietAlert(file:string){
  try{
    const {at,tool}=JSON.parse(readFileSync(file,'utf8'));
    const elapsed=Date.now()-at;
    if(!Number.isFinite(elapsed)||elapsed<300000)return;
    const name=['bash','powershell','read','grep','find','ls','code_graph','edit','write'].includes(tool)?tool:'инструмент';
    return `${name}: ${5+Math.floor(elapsed/60000)} мин без обновлений. Длительность не доказывает зависание. Сверь последний вызов и результат, при необходимости передай уточнение. Не дублируй поручение, не опрашивай статус.`;
  }catch{return;}
}
export function stopInfo(file:string){
  try{
    const s=JSON.parse(readFileSync(file,'utf8'));
    if(s.kind==='refusal'&&s.repeats===6&&s.period===2)return {kind:'refusal',summary:'Защита shell шесть раз отклонила одну команду. Между отказами повторялся другой вызов без нового результата. Не повторяй запрещённую команду. '};
    if(s.kind!=='tests'||![s.repeats,s.passed,s.seconds,s.errors].every(Number.isFinite))return;
    return {kind:'tests',summary:`Одна команда pytest: ${s.repeats} раз по ${s.passed} passed за ${s.seconds} с без правок; ошибок инструментов за период: ${s.errors}. Это не подтверждение финальной команды. Проверь сохранённую реализацию, не заказывай переписывание без конкретного пробела. `};
  }catch{return;}
}
export function stopSummary(file:string){return stopInfo(file)?.summary??'';}
// A failed parameter case can survive many edits even as the traceback changes.
// Count distinct test-edit rounds, never diagnostic reruns. This is advice only.
function testRepair(){
  let previous=new Map<string,number>(),edited=false,sent=false,round=0;
  const symptoms=new Map<string,Set<number>>();
  function clear(){previous.clear();symptoms.clear();edited=false;round=0;}
  return (event:TurnEndEvent)=>{
    if(sent||event.message?.role!=='assistant')return;
    const calls=event.message.content.filter(c=>c.type==='toolCall'),results=event.toolResults;
    if(!results?.length||calls.length!==results.length||results.some((r,i)=>r.toolCallId!==calls[i].id||r.toolName!==calls[i].name))return clear();
    if(results.some(r=>r.toolName==='edit'||r.toolName==='write')){
      if(results.some(r=>!['edit','write'].includes(r.toolName)))return clear();
      for(const [i,r] of results.entries())if(!r.isError){
        const name=String(calls[i].arguments.path??'').split(/[\\/]/).pop()!;
        if(!/^(?:test_.*|.*_test)\.py$/.test(name))return clear();
        if(!edited)round++;
        edited=true;
      }
      return;
    }
    if(results.length!==1||!['bash','powershell'].includes(results[0].toolName))return;
    if(!/(?:^|[\s/\\])pytest(?:\.exe)?(?:\s|$)/i.test(String(calls[0].arguments.command??'')))return;
    const r=results[0],text=r.content.map(x=>x.type==='text'?x.text:'').join('\n').replace(/\x1b\[[0-9;]*m/g,'');
    const ids=new Set<string>();
    for(const [,line] of text.matchAll(/^FAILED ([^\r\n]+\.py::[^\r\n]+)/gm)){
      const id=line.split(' - ')[0];
      if(id.includes('[')&&!id.endsWith(']'))continue; // ambiguous truncated parameter
      ids.add(digest(id.replaceAll('\\','/')));
    }
    if(!ids.size){
      if(/^FAILED /m.test(text)||(!r.isError&&/\b\d+ passed\b/.test(text)&&!/\b\d+ (?:failed|errors?)\b/.test(text)))return clear();
    }else{
      const next=new Map<string,number>();
      for(const id of ids)next.set(id,previous.has(id)?previous.get(id)!+Number(edited):1);
      if(![...next.keys()].some(id=>previous.has(id)))symptoms.clear();
      previous=next;edited=false;
    }
    // Trace and summary can arrive via different pytest invocations (grep vs tail).
    // Count a symptom once per edit round, without inferring a common cause.
    const error=text.match(/^E[ \t]+((?:[\w.]+Error:|assert )[^\r\n]+)/m)?.[1]?.trim();
    if(!error||!previous.size)return;
    const key=digest(error),versions=symptoms.get(key)??new Set<number>();
    versions.add(round);symptoms.set(key,versions);
    if(versions.size>=3&&[...previous.values()].some(n=>n>=6)){
      sent=true;
      return 'После нескольких раундов правок тестов один из сценариев pytest продолжает падать, в выводе повторяется диагностика. Не продолжай подбор ожиданий. Сверь фактический результат с контрактом и рабочим примером. Не меняй существующие API или старые проверки ради зелёного теста. Если причина не установлена, дай отчёт о препятствии с первым расхождением и уже исключёнными причинами.';
    }
  };
}
// Only a guard receipt can identify a refused command. A changing trailing
// echo label is irrelevant for repetition, never for permission or evidence.
function refusalLoop(){
  let key='',gap='',between='',first=0,count=0;
  function reset(){key=gap=between='';count=0;}
  function observe(turn:number,r:TurnEndEvent['toolResults'][number],cmd:string,denied?:string){
    if(!denied&&(!key||gap||r.isError||/\b(?:pytest|unittest)\b/i.test(cmd)))return reset();
    const label=/;[ \t]*echo[ \t]+([A-Za-z0-9_-]+)$/.exec(cmd.trim());
    const hash=digest([r.toolName,label?cmd.trim().slice(0,label.index):cmd.trim()]);
    if(!denied){
      const lines=r.content.map(x=>x.type==='text'?x.text:'').join('\n').trimEnd().split(/\r?\n/);
      if(label&&lines.at(-1)===label[1])lines.pop();
      // Ignore only a generated leaf in a Roles job temp directory, not arbitrary paths.
      gap=digest([hash,lines.map(line=>line.replace(/([\\/][0-9a-f-]{36}[\\/]tmp[\\/]tmp)[a-z0-9_]{8}$/i,'$1<random>'))]);
      return;
    }
    const signature=digest([denied,hash]);
    if(key!==signature||(count>=2&&gap!==between)){
      reset();key=signature;first=turn;
    }
    between=gap;gap='';count++;
    if(!between)return; // direct repetitions remain under the ordinary (including compacted) bounds
    const cycle={kind:'refusal',first,last:turn,repeats:count,period:2};
    if(count===3)return {warning:'Roles трижды отклонил одну и ту же команду. Не повторяй её с другими метками вывода. Используй разрешённый инструмент или сообщи о препятствии.',...cycle};
    if(count===5)return {notify:true,...cycle};
    if(count===6)return {stop:cycle};
  }
  return {reset,observe};
}
export function longToolDraft(m:TurnEndEvent['message']){
  return m.role==='assistant'&&m.stopReason==='toolUse'&&m.provider==='free-claude-code'&&m.model==='llamacpp/qwen4-35b-a3b'&&
    m.content.some(b=>b.type==='toolCall')&&m.content.some(b=>b.type==='text'&&b.text.length>=2000);
}
export function loopMonitor(){
  const repair=testRepair(),ordinary=ordinaryLoops();
  return (event:TurnEndEvent,cwd:string,files:string[],compacted:boolean,refusal?:{id:string;kind:string},finalCheck?:string)=>{
    const advice=repair(event);
    return ordinary(event,cwd,files,compacted,refusal,finalCheck)??(advice?{advice}:undefined);
  };
}
function ordinaryLoops(){
  let previous='',failed=0,warned=false;
  const turns:{hash:string;turn:number;failure:boolean}[]=[];
  const tests=new Map<string,{hash:string;turn:number;first:number;at:number;count:number}>();
  let level=0,errors=0,step=0;
  const refused=refusalLoop();
  function reset(){turns.length=0;failed=0;warned=false;tests.clear();level=errors=0;refused.reset();}
  return (event:TurnEndEvent,cwd:string,files:string[],compacted:boolean,refusal?:{id:string;kind:string},finalCheck?:string)=>{
    const m=event.message,results=event.toolResults;
    const calls=m?.role==='assistant'?m.content.filter(c=>c.type==='toolCall'):[];
    if(!results?.length||results.length!==calls.length||results.some((r,i)=>r.toolCallId!==calls[i].id||r.toolName!==calls[i].name||(!r.isError&&!reads.has(r.toolName)))){reset();return;}
    let stamp:string;
    try{stamp=digest(files.map(file=>{const st=statSync(resolve(cwd,file),{throwIfNoEntry:false});return st&&[st.size,st.mtimeMs,st.ctimeMs];}));}catch{reset();return;}
    if(previous!==stamp)reset();previous=stamp;
    step++;
    // Preserve only the assigned command across longer read-only inspection gaps.
    const assigned=finalCheck&&files.length?digest(finalCheck):undefined;
    for(const [k,v] of tests)if(k!==assigned&&step-v.turn>6)tests.delete(k);
    errors+=results.filter(r=>r.isError).length;
    const shell=results.length===1&&['bash','powershell'].includes(results[0].toolName);
    let refusalResult:ReturnType<typeof refused.observe>;
    if(!shell)refused.reset();
    if(shell){
      const r=results[0],cmd=String(calls[0].arguments.command??'');
      refusalResult=refused.observe(event.turnIndex,r,cmd,refusal&&r.isError&&refusal.id===r.toolCallId?refusal.kind:undefined);
      if(/(?:^|[\s/\\])pytest(?:\.exe)?(?:\s|$)/i.test(cmd)){
        const text=r.content.map(x=>x.type==='text'?x.text:'').join('\n').trim().replace(/\b(in |took )\d+(?:\.\d+)?s\b/g,'$1<s>');
        const pass=text.match(/\b([1-9]\d*) passed\b/);
        if(!pass||r.isError||/\b[1-9]\d* (?:failed|errors?)\b/i.test(text)){
          tests.clear();level=errors=0; // keep generic detection of repeated test failures
        }else{
        const key=digest(cmd),hash=digest(text),old=tests.get(key);
        if(old&&old.hash!==hash)reset();
        const row=tests.get(key)??{hash,turn:step,first:event.turnIndex,at:Date.now(),count:0};
        row.turn=step;row.count++;tests.set(key,row);turns.length=0;failed=0;
        const cycle={kind:'tests',first:row.first,last:event.turnIndex,repeats:row.count,passed:Number(pass[1]),seconds:Math.floor((Date.now()-row.at)/1000),errors};
        if(row.count>=6)return {stop:cycle};
        if(row.count>=5&&level<5){level=5;return {warning:'Пять одинаковых успешных прогонов без правок. Заверши работу и дай итоговый отчёт сейчас. Не повторяй тесты; явно укажи непроверенное.',...cycle};}
        if(row.count>=3&&level<3){level=3;return {warning:'Три одинаковых успешных прогона без правок. Не повторяй проверку; сверь бриф и представь результат.',...cycle};}
        return;
        }
      }
    }
    const failure=results.every(r=>r.isError);
    failed=failure?failed+1:0;
    const hash=digest(results.map((r,i)=>r.isError?diagnostic(r.toolName,r.content,calls[i].arguments):[r.toolName,calls[i].arguments,r.content]));
    turns.push({hash,turn:event.turnIndex,failure});
    const n=turns.length;
    for(let period=1;period*2<=n;period++){
      let i=n-1;while(i>=period&&turns[i].hash===turns[i-period].hash)i--;
      const repeats=Math.floor((n-1-i)/period)+1;
      if(repeats<2)continue;
      const errors=turns.slice(n-period).some(t=>t.failure);
      // Keep the established three-cycle post-compaction bound. Before
      // compaction allow a second chance and ordinary re-reads during work.
      const limit=compacted?3:6;
      const cycle={period,first:turns[n-period*repeats].turn,last:event.turnIndex};
      if(repeats>=limit)return {stop:cycle};
      if(repeats===(compacted?2:3)&&!warned){
        warned=true;
        return {warning:errors?'Повторяется та же ошибка. Не меняй только аргументы: проверь причину и выбери другой разрешённый способ.':'Повторяются те же действия с тем же результатом. Используй уже полученные данные или смени способ.',...cycle};
      }
      if(repeats===limit-1&&warned)return {notify:true,...cycle};
    }
    // Distinct failures alone are not proof of a cycle. Report once, do not abort.
    if(failed===8)return {notify:true,first:turns[n-failed].turn,last:event.turnIndex};
    if(!failure&&!turns.slice(-3,-1).some(t=>t.hash===hash))warned=false;
    return refusalResult;
  };
}
