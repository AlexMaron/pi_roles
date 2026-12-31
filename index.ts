import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import register from './.pi/extensions/roles.ts';

export default function globalRoles(pi:ExtensionAPI){
  if(['roles.ts','roles.js','roles/index.ts','roles/index.js'].some(file=>existsSync(resolve(process.cwd(),'.pi/extensions',file))))return;
  return register(pi);
}
