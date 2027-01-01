// node .pi/tests/roles-rework.mjs <Pi CLI>. Installed extension, disposable registry, no worker.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';import {randomUUID,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';
const cli=path.resolve(process.argv[2]),req=createRequire(cli),mods=path.resolve(path.dirname(cli),'../../..');
const alias=Object.fromEntries(['@earendil-works/pi-coding-agent','@earendil-works/pi-ai','@earendil-works/pi-tui'].map(n=>[n,path.join(mods,n)]));
alias['typebox/value']=req.resolve('typebox/value');alias.typebox=req.resolve('typebox');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'roles-resume-'))),prior=process.cwd();
try{
 const cwd=path.join(root,'workspace'),agent=path.join(root,'agent'),parent=path.join(root,'session.jsonl');
 fs.mkdirSync(path.join(cwd,'.pi'),{recursive:true});fs.mkdirSync(agent);fs.writeFileSync(parent,'');
 process.chdir(cwd);process.env.PI_CODING_AGENT_DIR=agent;
 const loader=req('jiti').createJiti(import.meta.url,{alias});
 const load=f=>loader.import(fileURLToPath(new URL('../'+f,import.meta.url)));
 const {default:init,reworkSnapshot}=await load('extensions/roles.ts'),{initialProfiles,capacity,teamHint}=await load('lib/roles-profiles.ts');
 const p=initialProfiles();p.profiles.low.junior.enabled=true;p.profiles.low.junior.parallel=2;
 for(const k of ['middle','senior'])p.profiles.low[k].enabled=false;
 for(const [active,n] of [[[],2],[[{}],1],[[{}, {level:'junior'}],0]]){
  assert.equal(capacity(p,active).free,n);assert(teamHint(p,active).includes(`junior: ${n}/2 свободно`));
 }
 fs.writeFileSync(path.join(cwd,'.pi','roles-profiles.json'),JSON.stringify(p));
 const bus={},tools={};init({events:{on:(name,fn)=>bus[name]=fn,emit:(k,x)=>bus[k]?.(x)},on(){},registerCommand(){},registerTool:t=>tools[t.name]=t});
 const session=randomUUID(),id=randomUUID(),tree=randomUUID(),topic='episode',task='D';
 const dir=path.join(agent,'goal-guard-roles',createHash('sha256').update(process.platform==='win32'?cwd.toLowerCase():cwd).digest('hex'));
 const folder=path.join(dir,id),job={id,topic,taskId:task,parent,parentSessionId:session,profile:'project-author',controlled:true,tree:{id:tree,repo:'project',base:'a'.repeat(40)},files:['project/test.py'],brief:'private',level:'junior',created:Date.now(),pid:process.pid};
 fs.mkdirSync(folder,{recursive:true});fs.mkdirSync(path.join(cwd,'worktrees',tree,'project'),{recursive:true});fs.writeFileSync(path.join(folder,'job.json'),JSON.stringify(job));
 const entries=[],ctx={cwd,mode:'tui',hasUI:true,isProjectTrusted:()=>true,sessionManager:{getSessionFile:()=>parent,getSessionId:()=>session,getEntries:()=>entries,getBranch:()=>entries}};
 const check=(extra={})=>{let result;bus['work:rework']({ctx,id,topic,task,session,reply:v=>result=v,...extra});return result};
 entries.push({type:'custom_message',customType:'goal-guard-roles.completion',details:{jobIds:[id]}});
 assert.equal(check(),undefined);fs.writeFileSync(path.join(folder,'exit.json'),'{"code":0}');
 assert.equal(reworkSnapshot(ctx,id,topic,task)?.tree,tree);
 assert.deepEqual(check(),{tree,files:job.files,tool:'roles_dispatch',mode:'direct',free:true,level:'junior',profile:job.profile});
 for(const change of [{session:randomUUID()},{topic:'other'},{task:'K'},{id:randomUUID()}])assert.equal(check(change),undefined);
 const peer=randomUUID();fs.mkdirSync(path.join(dir,peer));fs.writeFileSync(path.join(dir,peer,'job.json'),JSON.stringify({...job,id:peer,topic:'different',split:true}));assert.equal(check(),undefined);
 fs.writeFileSync(path.join(dir,peer,'exit.json'),'{}');assert.equal(check().tree,tree);
 const marker=path.join(cwd,'HOLD');fs.writeFileSync(marker,'');assert.equal(check(),undefined);fs.unlinkSync(marker);
 const receipt=entries.pop();assert.equal(check(),undefined);entries.push(receipt);
 fs.writeFileSync(path.join(folder,'integrated.json'),'{}');assert.equal(check(),undefined);
 let conflict;bus['work:conflict']=v=>conflict=v;
 bus['work:backlog']=q=>q.reply({key:'test',tasks:['K'],sent:[],reviewing:false,canWait:false});
 bus['work:control']=q=>q.reply(true,'K');
 await assert.rejects(tools.roles_dispatch.execute('missing',{taskId:'K',topic:'other',queue:'launch',profile:'project-author',workKind:'primary'},undefined,undefined,ctx),/не запрет обычной выдачи/);
 assert.deepEqual(conflict,{session,call:'missing'});
 let classified=0;const history={tool:'roles_dispatch',input:JSON.stringify({queue:'launch',taskId:'K'}),output:'Нет соответствующего брифа в текущем запасе.',conflict:()=>classified++};
 for(const patch of [{},{tool:'bash'},{input:'{'},{input:'{}'},{output:'HOLD'}])bus['work:classify-history']({...history,...patch});
 assert.equal(classified,1);
 console.log('Roles: cold rework, same owner/topic/task, receipt, live overlap and integration checks passed');
}finally{process.chdir(prior);fs.rmSync(root,{recursive:true,force:true})}
