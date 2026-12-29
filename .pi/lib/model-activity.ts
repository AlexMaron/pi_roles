import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import type {ExtensionAPI,ExtensionContext} from '@earendil-works/pi-coding-agent';

// Pinned to the loaded project extension, not the model's working directory or prompt.
// Main-session policy, not a ban on development.
export const orchestratorOnly=existsSync(new URL('../orchestrator-only',import.meta.url));
export const FREE='adb-openrouter',CODEX='openai-codex';

// Passive provider observations. Never retain raw events, account or header data.
export function quotaObserver(pi:ExtensionAPI){
 let last='';
 function sample(ctx:ExtensionContext,get:(s:string,k:string)=>unknown){
  try{
   if(!ctx.isProjectTrusted()||!ctx.sessionManager.getSessionFile())return;
   const rows=[];
   for(const slot of ['primary','secondary']){
    const value=(k:string)=>{const v=get(slot,k);return typeof v==='number'||typeof v==='string'&&v.trim()?Number(v):NaN;};
    const used=value('used_percent'),minutes=value('window_minutes'),reset=value('reset_at');
    if(used>=0&&used<=100&&Number.isSafeInteger(minutes)&&minutes>0&&Number.isSafeInteger(reset)&&reset>0)rows.push({used,minutes,reset});
   }
   if(!rows.length)return;
   const key=JSON.stringify([ctx.sessionManager.getSessionId(),Math.floor(Date.now()/60000),rows]);
   if(last===key)return;
   for(const row of rows)pi.appendEntry('codex.quota.v1',row);
   last=key;
  }catch{/* telemetry never controls inference */}
 }
 pi.on('after_provider_response',(e,c)=>{if(c.model?.provider===CODEX||c.model?.provider==='adb-router')sample(c,(s,k)=>e.headers[`x-codex-${s}-${k.replaceAll('_','-')}`]);});
 pi.on('provider_stream_event',(e,c)=>{
  const data=e.data as any;
  if(e.provider===CODEX&&data?.type==='codex.rate_limits')sample(c,(s,k)=>data.rate_limits?.[s]?.[k]);
 });
}
const EVENT='model-activity.v1';
// One metadata-only contract for extension-initiated calls. Never store payloads or raw errors.
export async function modelCall<T extends {stopReason?:string;provider?:string;model?:string}>(pi:ExtensionAPI,c:ExtensionContext,role:string,model:{provider:string;id:string},run:()=>Promise<T>):Promise<T>{
 const sm=c.sessionManager,session=sm.getSessionId(),file=sm.getSessionFile(),id=randomUUID();
 const mark=(phase:string)=>{try{if(sm.getSessionId()===session&&sm.getSessionFile()===file)pi.appendEntry(EVENT,{id,role,provider:model.provider,model:model.id,phase});}catch{/* Observation cannot retry or change a model request. */}};
 mark('start');try{const r=await run();mark(r.provider!==model.provider||r.model!==model.id?'mismatch':r.stopReason??'returned');return r;}catch(e){mark('error');throw e;}
}
const field=(s:unknown)=>typeof s==='string'&&s.length<=200&&/^[\w.:/@+ -]+$/u.test(s)?s:'';
const phases:Record<string,string>={start:'начат · исход пока не записан',stop:'ответ',toolUse:'вызов инструмента',error:'ошибка',aborted:'отменён',length:'лимит длины',mismatch:'ответ другой модели',returned:'возврат'};
export function modelActivity(entries:readonly any[],mainRole='Оркестратор'){
 const rows=new Map<string,{role:string;provider:string;model:string;phase:string;at:string}>();
 for(const e of entries){const m=e.type==='message'&&e.message?.role==='assistant'?e.message:null,d=e.type==='custom'&&(e.customType===EVENT||e.customType==='roles.model-call.v1')?e.data:null;if(!m&&!d)continue;
 const provider=field(m?.provider??d?.provider),model=field(m?.model??d?.model),role=m?mainRole:field(d.role),id=m?e.id:d.id;if(!provider||!model||!role||typeof id!=='string')continue;
 const phase=m?m.stopReason:d.phase;rows.set((m?'msg:':'call:')+id,{role,provider,model,phase:Object.hasOwn(phases,phase)?phases[phase]:'исход не указан',at:typeof e.timestamp==='string'?e.timestamp:''});}
 return [...rows.values()].reverse();
}

// Bounded metadata for one Roles assignment, never computed from its warm journal.
const valid=(s:unknown): s is string=>typeof s==='string'&&/^[\w.:/@+-]{1,160}$/.test(s);
const physical=(x:any)=>valid(x?.provider)&&valid(x?.model)&&x.provider!=='adb-router'&&x.provider!=='unknown'?`${x.provider}/${x.model}`:undefined;
const free=(m:any)=>typeof m.model==='string'&&m.model.endsWith(':free')&&
 (m.provider===FREE||m.provider==='free-claude-code'&&m.model.startsWith('open_router/'));
export function responseLabel(m:any){const id=physical(m);return id?`${free(m)?'FREE ':m.provider===CODEX?'Codex ':''}${id}`:'модель неизвестна';}
export function modelStats(){return {decisions:0,responses:0,free:0,codex:0,errors:0,other:0,switches:0,responseSwitches:0,refused:0,lastSwitch:undefined as string|undefined,lastRoute:undefined as string|undefined,why:undefined as string|undefined,lastResponse:undefined as string|undefined,lastFailure:undefined as string|undefined};}
export function modelObservation(s:ReturnType<typeof modelStats>,phase:'selected'|'finished'|'refused',m:any){
 const id=physical(m);
 if(phase==='refused'){s.refused++;s.lastFailure='маршрут отклонён';return;}
 if(phase==='selected'){
   s.decisions++;
   if(id&&s.lastRoute&&s.lastRoute!==id){s.switches++;s.lastSwitch=`${s.lastRoute} → ${id}`;}
   s.lastRoute=id;
   s.why=typeof m.why==='string'&&/^[\w .:/-]{1,150}$/.test(m.why)?m.why:undefined;return;
 }
 // Virtual routing failures are recorded separately by the route observer.
 if(m.provider==='adb-router')return;
 if(m.stopReason==='error'||m.stopReason==='aborted'){s.errors++;s.lastFailure=`${id??'модель неизвестна'} (${m.stopReason})`;return;}
 if(!id||!['stop','toolUse','length'].includes(m.stopReason)){s.other++;return;}
 const label=responseLabel(m);
 s.responses++;s.free+=Number(free(m));s.codex+=Number(m.provider===CODEX);
 s.responseSwitches+=Number(!!s.lastResponse&&s.lastResponse!==label);s.lastResponse=label;
}
export function describeModels(s:ReturnType<typeof modelStats>,compact=false,partial=false){
 const response=s.lastResponse??'ответ не подтверждён';
 if(compact)return response+(s.lastRoute&&(!s.lastResponse||!s.lastResponse.endsWith(' '+s.lastRoute)&&s.lastResponse!==s.lastRoute)?` · выбран ${s.lastRoute}`:'');
 return `${response}${s.lastRoute?` · выбран ${s.lastRoute}${s.why?` (${s.why})`:''}`:' · выбор не записан'}${s.lastSwitch?` · смена ${s.lastSwitch}`:''}${s.lastFailure?` · сбой: ${s.lastFailure}`:''} · ${partial?'видимый хвост: ':''}выборов ${s.decisions}, смен маршрута ${s.switches}, ответов ${s.responses} (FREE ${s.free}, Codex ${s.codex}, смен модели ${s.responseSwitches}), ошибок/отмен ${s.errors}${s.refused?`, отказов маршрута ${s.refused}`:''}${s.other?`, неопределённых ${s.other}`:''}`;
}
