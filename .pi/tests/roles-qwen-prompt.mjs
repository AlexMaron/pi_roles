// Real Roles dispatch handler and child Pi. Temporary parent TUI adapter, offline synthetic provider.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
const cli=path.resolve(process.argv[2]),require=createRequire(cli),mods=path.resolve(path.dirname(cli),'../../..');
const source=path.resolve(process.argv[3]||fileURLToPath(new URL('../',import.meta.url)));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'roles-prompt-')),cwd=path.join(tmp,'work'),agent=path.join(tmp,'agent'),pi=path.join(cwd,'.pi');
const rule='Не пиши промежуточные рассуждения, планы, пересказ задачи и черновики кода в текстовом ответе. Текст — только для итогового отчёта или препятствия.';
const alias=Object.fromEntries(['@earendil-works/pi-coding-agent','@earendil-works/pi-ai','@earendil-works/pi-tui'].map(n=>[n,path.join(mods,n)]));
alias['typebox/value']=require.resolve('typebox/value');alias.typebox=require.resolve('typebox');
process.env.PI_CODING_AGENT_DIR=agent;process.env.PI_OFFLINE='1';process.argv=[process.execPath,cli];
fs.mkdirSync(agent);fs.mkdirSync(path.join(pi,'extensions'),{recursive:true});fs.mkdirSync(path.join(pi,'agents'));
for(const f of ['extensions/roles.ts','lib/model-activity.ts','lib/goal-process.ts',...['work','profiles','shell','live','worktree','process','monitor','brief','stage'].map(s=>'lib/roles-'+s+'.ts')]){
 if(!fs.existsSync(path.join(source,f))&&f==='lib/roles-stage.ts')continue;
 fs.mkdirSync(path.dirname(path.join(pi,f)),{recursive:true});fs.copyFileSync(path.join(source,f),path.join(pi,f));
}
const save=(file,data)=>fs.writeFileSync(path.join(pi,file),JSON.stringify(data));
save('project-safety.json',{stopDirectories:['.'],readOnlySessions:[]});fs.writeFileSync(path.join(pi,'agents/developer.md'),'Developer fixture marker.');
const id=randomUUID(),parent=path.join(tmp,'parent.jsonl');fs.writeFileSync(parent,JSON.stringify({type:'session',version:3,id,cwd})+'\n');
const loader=require('jiti').createJiti(import.meta.url,{alias});const {default:init}=await loader.import(path.join(pi,'extensions/roles.ts'));
const {initialProfiles}=await loader.import(path.join(pi,'lib/roles-profiles.ts'));
const tools={},hooks=[];init({events:{},registerTool:t=>tools[t.name]=t,registerCommand(){},on:(k,h)=>{if(k==='tool_call')hooks.push(h)}});
const ctx={cwd,mode:'tui',hasUI:true,isProjectTrusted:()=>true,sessionManager:{getSessionFile:()=>parent,getSessionId:()=>id,getEntries:()=>[],getBranch:()=>[]}};
const qwen='free-claude-code/llamacpp/qwen4-35b-a3b';
async function run(model,n){
 const provider=model.split('/')[0],name=model.slice(provider.length+1),proof=path.join(tmp,'proof-'+n);
 const profiles=initialProfiles();Object.assign(profiles.profiles.low.junior,{model,enabled:true,reasoning:'off'});save('roles-profiles.json',profiles);save('roles-model.json',{enabled:true,model,extension:'probe.ts',decompose:true});
 fs.writeFileSync(path.join(pi,'extensions/probe.ts'),`import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';import fs from 'node:fs';
 export default function(pi){pi.registerProvider(${JSON.stringify(provider)},{api:'fixture',apiKey:'fixture',baseUrl:'http://127.0.0.1:1',models:[{id:${JSON.stringify(name)},name:'fixture',reasoning:false,input:['text'],contextWindow:65536,maxTokens:1000,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}],streamSimple(m,c){
 const s=createAssistantMessageEventStream();fs.writeFileSync(${JSON.stringify(proof)},JSON.stringify({system:JSON.stringify(c.messages.filter(x=>x.role==='system')),model:m.id}));
 const message={role:'assistant',provider:m.provider,api:m.api,model:m.id,timestamp:Date.now(),stopReason:'stop',content:[{type:'text',text:'fixture-ok'}],usage:{input:1,output:1,totalTokens:2,cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};s.push({type:'done',reason:'stop',message});s.end();return s;}})}`);
 const a={topic:'prompt-'+n,profile:'isolated',level:'junior',workKind:'primary',brief:{objective:'Без инструментов ответь только fixture-ok.'},criteria:[{input:'запрос',expected:'fixture-ok'}]};
 const call=randomUUID();for(const h of hooks)assert(!(await h({toolName:'roles_dispatch',toolCallId:call,input:a},ctx))?.block);
 const r=await tools.roles_dispatch.execute(call,tools.roles_dispatch.prepareArguments(a),undefined,undefined,ctx);
 const registry=path.join(agent,fs.readdirSync(agent).find(x=>x.endsWith('-roles')));
 const folder=path.join(registry,fs.readdirSync(registry).find(x=>x.length===64),r.details.jobId);
 for(let i=0;i<600&&!fs.existsSync(path.join(folder,'exit.json'));i++)await delay(100);
 assert(fs.existsSync(path.join(folder,'exit.json')),folder);
 assert.doesNotMatch(fs.readFileSync(path.join(folder,'stderr.log'),'utf8'),/Extension error|ReferenceError/);
 assert(fs.existsSync(proof),folder);const data=JSON.parse(fs.readFileSync(proof));assert.equal(data.model,name);assert(data.system.includes('Developer fixture marker.'));assert.equal(data.system.split(rule).length-1,model===qwen?1:0);
 const events=fs.readFileSync(path.join(folder,'events.jsonl'),'utf8');assert(events.split('\n').some(line=>{if(!line.startsWith('{'))return false;const e=JSON.parse(line);return e.type==='message_end'&&e.message.role==='assistant'&&e.message.stopReason==='stop'&&e.message.content.some(c=>c.text?.includes('fixture-ok'));}),folder);assert(!events.includes('extension_error'),folder);assert(!fs.readFileSync(path.join(folder,'brief.md'),'utf8').includes(rule));console.log(model,'prompt OK',folder);
}
for(const [n,m] of [qwen,'openai-codex/gpt-6.2-sol','openai-codex/gpt-6.3-astra','free-claude-code/llamacpp/other'].entries())await run(m,n);
