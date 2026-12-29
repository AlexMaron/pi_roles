import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const STAGE_TOOL='roles_run_guarded_stage';
export const STAGE_TOPIC='afk-stage-collection';
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
export type StageRequest={policy:string;object:string};
export type StageReceipt=StageRequest&{job:string;session:string;brief:string;expires:number};

function policy(cwd:string){
  const file=path.join(cwd,'.pi','roles-stage-policy.json');
  if(!fs.lstatSync(file).isFile()||path.relative(fs.realpathSync(cwd),fs.realpathSync(file))!==path.join('.pi','roles-stage-policy.json'))throw Error('Неверный путь политики Stage Roles.');
  const bytes=fs.readFileSync(file),p=JSON.parse(bytes.toString('utf8'));
  if(!p||Object.keys(p).sort().join(',')!=='enabled,revision,route' || p.enabled!==true || !Number.isSafeInteger(p.revision)||p.revision<1 || p.route!=='season-dev-one')throw Error('Политика Stage Roles отключена или недействительна.');
  return sha(bytes);
}
export function stageRequest(cwd:string,topic:string|undefined,row:Record<string,unknown>):StageRequest{
  if(topic!==STAGE_TOPIC||row.kind!=='standard'||typeof row.object!=='string'||!ID.test(row.object)||
    row.source!=='season'||row.action!=='capture-dev'||row.artifact!=='stage-dev-season-'+row.object||row.limits!=='one-start/12-minutes')throw Error('Standard допускает только точное назначение season-dev-one.');
  try{return {policy:policy(cwd),object:row.object};}catch{throw Error('Нет действующей постоянной политики Stage Roles.');}
}
export function currentStage(cwd:string,r:StageRequest){
  try{return ID.test(r.object)&&policy(cwd)===r.policy;}catch{return false;}
}
export function commandStage(cwd:string,r:StageReceipt,local:string|undefined){
  if(!local||!path.isAbsolute(local)||!currentStage(cwd,r)||!Number.isSafeInteger(r.expires)||r.expires<=Date.now())throw Error('Квитанция Stage отозвана или штатный Python не настроен.');
  return {file:path.join(local,'AdbAutoPlayer','python.exe'), args:['-E','-s',path.join(cwd,'project','scripts','afk','run_guarded_afk_stages.py'),
    '--mode','season','--season-dev-staged','--capture','--max-starts','1','--max-minutes','12','--output',`F:/AdbAutoPlayer-Stages/stage-dev-season-${r.object}`,
    '--roles-policy-sha256',r.policy,'--roles-expires-ms',String(r.expires)]};
}
