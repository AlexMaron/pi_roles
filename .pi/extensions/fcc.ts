// Use FCC's bundled Pi provider and its own server startup lock, without starting a second Pi.
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const bootstrap=`
import json, os
from pathlib import Path
from free_claude_code.cli.launchers.common import ensure_proxy_available
from free_claude_code.cli.launchers.pi import pi_extension_path
from free_claude_code.config.loader import ManagedConfigStore
settings = ManagedConfigStore().read().settings
assert settings.host == '127.0.0.1' and settings.proxy_auth_enabled
url = f'http://127.0.0.1:{settings.port}'
auth = json.loads((Path.home()/'.pi/agent/auth.json').read_text(encoding='utf8'))
env = {k:v for k,v in os.environ.items() if not k.startswith(('PI_', 'FCC_PI_'))}
env['OPENROUTER_API_KEY'] = auth['adb-openrouter']['key']
if ensure_proxy_available(url, env=env):
    raise SystemExit(1)
print(json.dumps([url,settings.proxy_auth_token,str(pi_extension_path())]))
`;

export default async function fcc(pi:ExtensionAPI){
  let worker: {check:()=>void}|undefined;
  pi.events.emit('roles:developer',(context:{check:()=>void})=>{worker=context;});
  if(!worker)return;
  const dir=join(homedir(),'.pi','agent','fcc');
  const {stdout}=await promisify(execFile)(join(dir,'.venv','Scripts','python.exe'),['-I','-c',bootstrap],{cwd:dir,windowsHide:true});
  const [url,token,extension]=JSON.parse(stdout);
  process.env.FCC_PI_BASE_URL=url;
  process.env.FCC_PI_API_KEY=token;
  const provider=await import(pathToFileURL(extension).href);
  await provider.default(pi);
  pi.on('before_provider_request',()=>{worker!.check();});
}
