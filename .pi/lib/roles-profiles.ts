import * as fs from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {getSupportedThinkingLevels} from '@earendil-works/pi-ai';
import {matchesKey,truncateToWidth} from '@earendil-works/pi-tui';

export const modes=['low','middle','high'] as const;
export const classes=['senior','middle','junior'] as const;
export const efforts=['off','minimal','low','medium','high','xhigh','max'] as const;
export type Mode=typeof modes[number];
type Class=typeof classes[number];
type Effort=typeof efforts[number];
type Slot={enabled:boolean;parallel:number;model:string;reasoning:Effort;context?:'fresh'|'task'};
const contextOf=(s:Slot)=>s.context??(s.model==='openai-codex/gpt-6.2-sol'?'task':'fresh');
const contextLabel=(s:Slot)=>contextOf(s)==='task'?'Shared task':'Fresh';
type Team=Record<Class,Slot>;
export type Profiles={active:Mode;profiles:Record<Mode,Team>};
type Running={level?:Class;stage?:unknown;split?:boolean;extension?:string;mode?:Mode};
export const defaults=(mode:Mode):Team=>({
  senior:{enabled:mode==='high',model:'openai-codex/gpt-6.3-astra',reasoning:'medium',parallel:1},
  middle:{enabled:true,model:'openai-codex/gpt-6.2-sol',reasoning:mode==='low'?'low':'medium',parallel:mode==='high'?2:1},
  junior:{enabled:true,model:'free-claude-code/llamacpp/qwen4-35b-a3b',reasoning:'off',parallel:2},
});
export function initialProfiles():Profiles{return {active:'low',profiles:{low:defaults('low'),middle:defaults('middle'),high:defaults('high')}};}
export function validate(p:Profiles){
  if(!modes.includes(p?.active))throw Error('Неизвестный профиль Roles.');
  for(const m of modes){
    const team=p.profiles?.[m];
    for(const k of classes){
      const slot=team?.[k];
      if(!slot||slot.context!==undefined&&!['fresh','task'].includes(slot.context)||typeof slot.enabled!=='boolean'||!Number.isSafeInteger(slot.parallel)||slot.parallel<1||typeof slot.model!=='string'||!/^[\w.-]+\/[\w.:/@+-]+$/.test(slot.model)||!efforts.includes(slot.reasoning))throw Error(`Проверь настройки ${m} / ${k}.`);
    }
    if(!classes.some(k=>team[k].enabled))throw Error(`${m}: включи хотя бы один класс.`);
  }
  return p;
}
import {getAgentDir} from '@earendil-works/pi-coding-agent';
const installed=fs.existsSync(new URL('../../index.ts',import.meta.url));
const file=(cwd:string)=>{
  const local=join(cwd,'.pi','roles-profiles.json');
  return !installed||fs.lstatSync(local,{throwIfNoEntry:false})?local:join(getAgentDir(),'roles-profiles.json');
};
export function readProfiles(cwd:string):Profiles|undefined{
  const f=file(cwd),st=fs.lstatSync(f,{throwIfNoEntry:false});
  if(!st||fs.existsSync(join(cwd,'.pi','developer-sol-only')))return;
  if(!st.isFile()||st.nlink!==1)throw Error('Небезопасный путь roles-profiles.json');
  return validate(JSON.parse(fs.readFileSync(f,'utf8')));
}
export function saveProfiles(cwd:string,p:Profiles,prior:Profiles|undefined){
  if(fs.existsSync(join(cwd,'.pi','developer-sol-only')))throw Error('Активен developer-sol-only.');
  if(JSON.stringify(readProfiles(cwd))!==JSON.stringify(prior))throw Error('Настройки уже изменены. Открой меню заново.');
  const f=file(cwd),tmp=f+'.'+randomUUID()+'.tmp';
  try{fs.writeFileSync(tmp,JSON.stringify(validate(p),null,2)+'\n',{flag:'wx',mode:0o600,flush:true});fs.renameSync(tmp,f);}
  finally{fs.rmSync(tmp,{force:true});}
}
export function capacity(p:Profiles,active:Running[]){
  const team=p.profiles[p.active];
  const rows=classes.map(level=>{
    const slot=team[level],limit=slot.enabled?slot.parallel:0;
    const used=active.filter(j=>!j.stage&&(j.split&&j.extension&&!j.mode?'junior':j.level)===level).length;
    return {level,limit,used,free:Math.max(0,limit-used)};
  });
  const total=rows.reduce((n,r)=>n+r.limit,0),used=active.filter(j=>!j.stage).length;
  const line=p.active.toUpperCase()+'  '+rows.map(r=>`${r.level[0].toUpperCase()} ${r.limit||r.used?`${r.used}/${r.limit}`:'—'}`).join('  ');
  const free=Math.max(0,total-used);
  // A legacy reservation without a class consumes global capacity too.
  return {rows:rows.map(r=>({...r,free:Math.min(r.free,free)})),total,free,line};
}
export function choose(p:Profiles,level:Class|undefined){
  const team=p.profiles[p.active];
  const k=level??(['junior','middle','senior'] as const).find(k=>team[k].enabled);
  if(!k||!classes.includes(k)||!team[k].enabled)throw Error(`Класс ${k} выключен в ${p.active}. Выбери доступный класс.`);
  const {model,reasoning}=team[k];
  return {mode:p.active,level:k,model,reasoning,split:true,context:contextOf(team[k])};
}
export function teamHint(p:Profiles,active:Running[]){
  const {rows,free}=capacity(p,active);
  return `Roles ${p.active.toUpperCase()}: свободно всего ${free}. `+rows.map(r=>`${r.level}: ${r.limit?`${r.free}/${r.limit} свободно, ${p.profiles[p.active][r.level].model}, ${p.profiles[p.active][r.level].reasoning}, ${contextLabel(p.profiles[p.active][r.level])}`:'выключен'}`).join('; ')+'. Выбирай только level, модель и reasoning назначает Roles. Назначай только включённые классы.'+
    (p.profiles[p.active].junior.enabled?' Junior — локальные определённые контракты.':'')+
    (p.profiles[p.active].middle.enabled?' Middle — сложная логика и интеграция.':'')+
    (p.profiles[p.active].senior.enabled?' Senior — наиболее сложная инженерия, не пересмотр плана.':'')+
    (rows.filter(r=>r.limit).every(r=>r.level==='junior')?' Интеграцию раздели на посильные Junior проверяемые шаги, не меняя цель.':'')+
    (p.active==='low'&&p.profiles.low.junior.enabled&&p.profiles.low.middle.enabled?' LOW: обычные небольшие контракты — Junior. Крупную самостоятельную задачу со сложной логикой или интеграцией поручай Middle, даже если её можно разбить. Не занимай Middle мелочами ради загрузки. Неделимость не требуется.':'')+
    ' Shared task: разбей большую задачу на проверяемые этапы с тестами; после проверки отчёта выдавай следующий этап или исправление с тем же topic и классом. Новая задача — новый topic. Fresh: каждый этап в чистой сессии. Ищи независимые части всех явно готовых задач; учитывай зависимости и общие ресурсы. Для каждой выдачи кроме последней keepWorking:true. Если остаются свободные места, укажи soloReason в последней выдаче. Не создавай работу ради загрузки. Не жди соседей при наличии совместимой работы.';
}

type Catalog=Map<string,readonly Effort[]>;
export function catalog(ctx:ExtensionCommandContext,plugin?:{model:string}){
  const map:Catalog=new Map();
  for(const model of ctx.modelRegistry.getAvailable())map.set(model.provider+'/'+model.id,getSupportedThinkingLevels(model));
  // Worker-only extensions need not be registered in the main model picker.
  if(plugin&&!map.has(plugin.model))map.set(plugin.model,['off','minimal','low','medium','high']);
  return map;
}
const provider=(model:string)=>model.split('/')[0];
const modelId=(model:string)=>model.slice(model.indexOf('/')+1);
const cycle=<T>(values:readonly T[],v:T,step:number)=>values[(values.indexOf(v)+step+values.length)%values.length];
export async function editProfiles(ctx:ExtensionCommandContext,original:Profiles,models:Catalog){
  const p=structuredClone(original);let mode=p.active,index=0,error='';
  const fields=['Enabled','Provider','Model','Reasoning','Parallel workers','Context'];
  const save=classes.length*fields.length+1,reset=save+2;
  const providers=[...new Set([...models.keys()].map(provider))].sort();
  const options=(s:Slot,f:number):readonly string[]=>f===1?providers:f===2?[...models.keys()].filter(m=>provider(m)===provider(s.model)).map(modelId).sort():models.get(s.model)??[];
  const value=(s:Slot,f:number)=>[s.enabled?'[ ON ]':'[ OFF ]',provider(s.model),modelId(s.model),s.reasoning,String(s.parallel),contextLabel(s)][f];
  function set(s:Slot,f:number,v:string){
    if(f===1&&v!==provider(s.model))s.model=[...models.keys()].find(m=>provider(m)===v)!;
    if(f===2)s.model=provider(s.model)+'/'+v;
    if(f===3)s.reasoning=v as Effort;
    const supported=models.get(s.model);
    if(supported?.length&&!supported.includes(s.reasoning))s.reasoning=supported.includes('low')?'low':supported[0];
  }
  for(;;){
    const action=await ctx.ui.custom<'pick'|'save'|'cancel'>((tui,theme,keys,done)=>({
      render(width){
        const team=p.profiles[mode],rows=[`Profile       ◀ ${mode.toUpperCase()} ▶`,...classes.flatMap(k=>fields.map((field,i)=>`${k.padEnd(7)}  ${field.padEnd(16)} ${value(team[k],i)}`)),'Save','Cancel','Restore defaults · '+mode];
        const h=Math.max(1,Math.min(rows.length,(tui.terminal.rows??24)-7)),start=Math.max(0,Math.min(index-Math.floor(h/2),rows.length-h));
        return [theme.fg('accent',`Roles Settings · активен ${p.active.toUpperCase()} · слотов ${capacity({...p,active:mode},[]).total}`),
          ...rows.slice(start,start+h).map((r,i)=>theme.fg(i+start===index?'accent':'text',(i+start===index?'› ':'  ')+r)),
          theme.fg(error?'warning':'muted',error||'↑↓ выбор · ←→ изменить · Space toggle · Enter список · Ctrl+S сохранить · Esc отмена')].map(x=>truncateToWidth(x,width));
      },invalidate(){},handleInput(key){
        const enter=keys.matches(key,'tui.select.confirm'),step=matchesKey(key,'left')?-1:matchesKey(key,'right')?1:0;
        if(keys.matches(key,'tui.select.cancel')||enter&&index===save+1)return done('cancel');
        if(matchesKey(key,'ctrl+s')||enter&&index===save)return done('save');
        error='';
        if(keys.matches(key,'tui.select.up'))index=(index+reset)%(reset+1);
        else if(keys.matches(key,'tui.select.down'))index=(index+1)%(reset+1);
        else if(index===reset&&enter)p.profiles[mode]=defaults(mode);
        else if(index===0&&(enter||step))mode=cycle(modes,mode,step||1);
        else if(index>0&&index<save){
          const s=p.profiles[mode][classes[Math.floor((index-1)/fields.length)]],f=(index-1)%fields.length;
          if(f===5&&(step||enter||matchesKey(key,'space')))s.context=contextOf(s)==='task'?'fresh':'task';
          if(f===0&&(step||enter||matchesKey(key,'space')))s.enabled=!s.enabled;
          else if(f===4&&(step||enter))s.parallel=Math.max(1,s.parallel+(step||1));
          else if(f>0&&f<4){const choices=options(s,f);if(!choices.length)error='Модель недоступна. Выбери провайдера.';else if(enter)return done('pick');else if(step)set(s,f,cycle(choices,value(s,f),step));}
        }
        tui.requestRender();
      }
    }),{blocked:{kind:'question',message:'Roles Settings'}});
    if(action==='cancel'||!action)return;
    if(action==='save'){try{return validate(p);}catch(e){error=(e as Error).message;continue;}}
    const s=p.profiles[mode][classes[Math.floor((index-1)/fields.length)]],f=(index-1)%fields.length;
    const pick=await ctx.ui.select(`${fields[f]} · ${value(s,f)}`,[...options(s,f)]);
    if(pick)set(s,f,pick);
  }
}
