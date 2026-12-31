import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sliceInput } from './roles-work.ts';

const closed={additionalProperties:false};
const text=Type.String({minLength:1,pattern:'\\S',not:{pattern:'\\u0000'}});
const list=Type.Array(text,{minItems:1});
const step=Type.Object({call:Type.Optional(text),condition:Type.Optional(text),result:text},
  {...closed,anyOf:[{required:['call']},{required:['condition']}]});
export const Brief=Type.Object({
  objective:Type.String({...text,description:'Один самостоятельный результат, не ссылка на задачу.'}),
  interface:Type.Optional(Type.Object({function:text,inputs:Type.Optional(list),output:text},closed)),
  dataFlow:Type.Optional(Type.Array(step,{minItems:1,description:'Известные обязательные шаги по порядку: call и/или condition → result.'})),
  reuse:Type.Optional(list),
  testFixtures:Type.Optional(Type.Array(Type.Object({file:text,symbols:list},closed),{minItems:1})),
  constraints:Type.Optional(list),testGuidance:Type.Optional(list),
},closed);
export const Criteria=Type.Array(Type.Object({input:text,precondition:Type.Optional(text),expected:text},closed),
  {minItems:1,description:'Проверяемые сценарии, включая отказы. precondition — что должно оставаться корректным.'});
const documentSchema=Type.Object({brief:Brief,criteria:Criteria},closed);
export type BriefDocument=Static<typeof documentSchema>;
export const briefRule='Обычная выдача, доработка и prepare: brief — JSON-объект с objective; criteria — массив {input, precondition?, expected}. Для изменений нужны files с тестами и testCommand. Включай известные обязательные интерфейсы, маршрут dataFlow и reuse, полезные testFixtures и границы проверки testGuidance, особенно для Junior. Не выдумывай необязательные поля и не исследуй ради их заполнения. Сохраняй покрытие без лишней тестовой инфраструктуры. launch/drop — без повторения брифа.';

// Also called before Pi normalises optional nulls or coerces tool arguments.
export function documentOf(input:{brief?:unknown;criteria?:unknown}){
  const doc={brief:input.brief,criteria:input.criteria};
  if(!Value.Check(documentSchema,doc)){
    const error=Value.Errors(documentSchema,doc)[0];
    throw Error(`JSON-бриф ${error.instancePath}: ${error.message}. Нужны brief.objective и criteria [{input, expected}].`);
  }
  if(doc.brief.objective.trim().startsWith('@'))throw Error('Передай полный бриф вместо ссылки.');
  return doc;
}

export function compileBrief(cwd:string, input:{brief?:unknown;criteria?:unknown;files?:string[];testCommand?:string;indivisible?:string}){
  const document=documentOf(input), b=document.brief, api=b.interface;
  if((input.files===undefined)!==(input.testCommand===undefined))throw Error('Для изменений нужны и files, и testCommand.');
  const lines=[b.objective.trim()];
  if(!input.files)lines.push('Без изменения файлов.');
  if(api)lines.push(`Интерфейс: ${api.function}${api.inputs?'('+api.inputs.join(', ')+')':''} → ${api.output}`);
  b.dataFlow?.forEach((s,i)=>lines.push(`${i+1}. ${[s.condition&&'Если '+s.condition,s.call].filter(Boolean).join(': ')} → ${s.result}`));
  if(b.reuse)lines.push('Использовать существующие: '+b.reuse.join('; '));
  for(const item of b.constraints??[])lines.push('Граница: '+item);
  for(const f of b.testFixtures??[]){
    // Read references never extend the edit allowlist.
    sliceInput(cwd,{files:[f.file]});
    if(!fs.statSync(path.resolve(cwd,f.file.replaceAll('\\','/')),{throwIfNoEntry:false})?.isFile())throw Error(`testFixtures: нет файла ${f.file}. Укажи существующий пример или опусти поле.`);
    lines.push(`Тестовые примеры: ${f.file}: ${f.symbols.join(', ')}`);
  }
  for(const item of b.testGuidance??[])lines.push('Проверка: '+item);
  const brief=lines.join('\n');
  if(brief.length>8000)throw Error('Собранный бриф превышает 8000 символов.');
  const criteria=document.criteria.map(c=>`${c.input}${c.precondition?' (при условии: '+c.precondition+')':''} → ${c.expected}`);
  return {document,brief,...sliceInput(cwd,{...input,criteria})};
}
