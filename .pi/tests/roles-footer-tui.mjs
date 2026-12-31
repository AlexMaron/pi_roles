// node .pi/tests/roles-footer-tui.mjs <Pi dist/cli.js>
// Real fullscreen TUI over pipes with fixture dimensions; no model requests or Developer processes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const launcher = path.resolve(process.argv[2] ?? '');
assert(fs.statSync(launcher).isFile(), 'provide Pi dist/cli.js');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'roles-footer-')));
const cwd = path.join(tmp, 'fixture-work'), profile = path.join(tmp, 'profile');
const session = path.join(tmp, 'parent.jsonl'), parentSessionId = randomUUID();
const launcherSetup = path.join(tmp, 'terminal.cjs');
const pi = path.join(cwd, '.pi');
fs.mkdirSync(path.join(pi, 'extensions'), { recursive: true });
fs.mkdirSync(path.join(pi, 'lib'));
for (const file of ['extensions/roles.ts','lib/roles-monitor.ts','lib/roles-brief.ts','lib/roles-work.ts','lib/roles-profiles.ts','lib/roles-shell.ts','lib/roles-worktree.ts','lib/model-activity.ts','lib/roles-stage.ts','lib/goal-process.ts','lib/roles-process.ts','lib/roles-live.ts']) {
  fs.copyFileSync(new URL('../' + file, import.meta.url), path.join(pi, file));
}
fs.writeFileSync(launcherSetup, `
process.stdin.isTTY = process.stdout.isTTY = true;
process.stdout.columns = 112;
process.stdout.rows = 25;
`);
fs.writeFileSync(path.join(pi, 'extensions', 'fixture.ts'), `
export default function(pi) {
  pi.on('session_start', (e,c) => c.ui.setStatus('zz-fixture-status', 'other:' + e.reason));
  // An exit can start a delivery follow-up. Abort that synthetic turn before streaming.
  let completionTurn = false;
  pi.on('before_agent_start', e => {
    completionTurn = e.messageType === 'custom' && e.message.customType === 'goal-guard-roles.completion';
  });
  pi.on('agent_start', (_e, c) => { if (completionTurn) c.abort(); });
  pi.registerCommand('fixture-narrow', { handler: async () => {
    process.stdout.columns = 30;
    process.stdout.emit('resize');
  }});
  pi.registerProvider('fixture', {
    api: 'fixture-api', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
    models: [{ id:'local', name:'Local', reasoning:false, input:['text'], contextWindow:10000, maxTokens:1000,
      cost:{input:0,output:0,cacheRead:0,cacheWrite:0} }],
    streamSimple() {
      process.stderr.write('unexpected model request\\n');
      throw Error('unexpected model request');
    },
  });
}
`);
const registry = path.join(profile, 'goal-guard-roles', createHash('sha256').update(process.platform === 'win32' ? cwd.toLowerCase() : cwd).digest('hex'));
function activeJob(description, created) {
  const id = randomUUID(), folder = path.join(registry, id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'job.json'), JSON.stringify({ id, parent: session, parentSessionId,
    ...description, pid: process.pid, created }));
  return id;
}
const ids = [
  { brief: 'ID: a1b2c3d4 Profile: isolated TASK-07. Проверить доставку. Не показывать продолжение.' },
  { brief: 'Прочитать D:\\Fixture\\private.txt', shortTitle: 'Проверить перезагрузку' },
  { brief: 'Задача: Сверить отчёт' },
].map((description, i) => activeJob(description, 10 - i));
// This job has the same live PID and would sort first if receipts were ignored.
const deliveredTitle = 'Доставленное поручение';
const delivered = activeJob({ brief: deliveredTitle }, 11);
const now = Date.now(), timestamp = new Date(now).toISOString();
const stale = randomUUID();
if (process.platform === 'win32') {
  const folder = path.join(registry, stale), meta = path.join(folder, 'job.json');
  const old = new Date(now - 86_400_000);
  fs.mkdirSync(folder);
  fs.writeFileSync(meta, JSON.stringify({ id: stale, parent: session, parentSessionId,
    brief: 'Устаревшее поручение', pid: process.pid, created: +old }));
  fs.utimesSync(meta, old, old);
}
const usage = { input: 123, output: 45, cacheRead: 0, cacheWrite: 0, totalTokens: 168,
  cost: { input: 0.1, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.12 } };
fs.writeFileSync(session, [
  { type: 'session', id: parentSessionId, version: 3, cwd, timestamp },
  { type: 'message', id: 'seed', parentId: null, timestamp, message: { role: 'user', content: 'Fixture only', timestamp: now } },
  { type: 'usage', id: 'usage', parentId: 'seed', timestamp, usage },
  { type: 'custom_message', id: 'receipt', parentId: 'usage', timestamp, customType: 'goal-guard-roles.completion',
    content: 'Fixture receipt', display: false, details: { jobIds: [delivered] } },
].map(x => JSON.stringify(x) + '\n').join(''));

const osEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(SystemRoot|SystemDrive|windir|ComSpec|Path|PATHEXT|LANG|LC_.*)$/i.test(name)));
const child = spawn(process.execPath, ['--require', launcherSetup, launcher, '--session', session,
  '--tui-mode', 'fullscreen', '--approve', '--offline', '--model', 'fixture/local', '--no-tools', '--no-mcp'], {
  cwd, env: { ...osEnv, HOME: tmp, USERPROFILE: tmp, APPDATA: tmp, LOCALAPPDATA: tmp, XDG_CONFIG_HOME: tmp,
    TMPDIR: tmp, TEMP: tmp, TMP: tmp, PI_CODING_AGENT_DIR: profile, PI_PROGRAM_STATUS: '0' },
  windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
});
const closed = new Promise(resolve => child.once('close', resolve));
let buffer = '', stderr = '';
const screen = [];
const frameEnd = '\x1b[?2026l';
child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
child.stdout.setEncoding('utf8').on('data', data => {
  const frames = (buffer + data).split(frameEnd);
  buffer = frames.pop();
  for (const frame of frames) {
    if (frame.includes('\x1b[2J')) screen.length = 0;
    // Fullscreen Pi addresses the rows it redraws; retain unchanged rows.
    for (const match of frame.matchAll(/\x1b\[(\d+);1H\x1b\[2K(.*?)(?=\x1b\[\d+;\d+H|$)/gs)) {
      screen[Number(match[1]) - 1] = stripVTControlCharacters(match[2]).trim();
    }
  }
});
async function waitFor(test) {
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    if (test(screen)) return;
    await sleep(50);
  }
  assert.fail(`Expected screen not drawn:\n${screen.join('\n')}\n${stderr}`);
}
const roles = s => s.filter(line => line?.startsWith('Developer:'));
const guard = s => s.find(line => line?.includes('other:'));
const wide = 'Developer: 3 · Проверить доставку · ответ не подтверждён, Проверить перезагрузку · ответ не подтверждён +1';
try {
  await waitFor(s => roles(s)[0] === wide && guard(s)?.includes('other:startup'));
  assert.equal(roles(screen).length, 1);
  assert(!roles(screen)[0].includes(deliveredTitle), 'delivered job with live PID is excluded');
  assert(!guard(screen).includes('Developer:'), 'unrelated status remains independent in the footer');
  assert(!roles(screen)[0].includes('Устаревшее поручение'), 'reused PID not counted after probing');
  assert(screen.some(line => line?.includes('fixture-work')));
  assert(screen.some(line => /↑123.*↓45.*\$0\.120.*local/.test(line ?? '')), 'stock model, token and cost row');
  child.stdin.write('/reload\r');
  await waitFor(s => roles(s)[0] === wide && guard(s)?.includes('other:reload'));
  child.stdin.write('/roles settings\r');
  await waitFor(s=>s.some(l=>l?.includes('Roles Settings'))&&s.some(l=>l?.includes('Parallel workers')));
  child.stdin.write('\x1b');await waitFor(s=>!s.some(l=>l?.includes('Roles Settings')));
  const profileFile=path.join(pi,'roles-profiles.json');assert(!fs.existsSync(profileFile));
  child.stdin.write('/roles profile high\r');
  await waitFor(s=>s.some(l=>l?.startsWith('HIGH  S ')));
  assert.equal(JSON.parse(fs.readFileSync(profileFile)).active,'high');
  child.stdin.write('/roles settings\r');await waitFor(s=>s.some(l=>l?.includes('Roles Settings')));
  child.stdin.write('\x1b[B');await sleep(80);child.stdin.write(' ');await sleep(80);child.stdin.write('\x13');
  await waitFor(()=>JSON.parse(fs.readFileSync(profileFile)).profiles.high.senior.enabled===false);
  child.stdin.write('/roles profile low\r');await waitFor(s=>s.some(l=>l?.startsWith('LOW  S ')));
  fs.unlinkSync(profileFile);await waitFor(s=>roles(s)[0]===wide);
  child.stdin.write('/fixture-narrow\r');
  await waitFor(s => roles(s)[0]?.startsWith('Developer: 3') && roles(s)[0].length <= 30 && guard(s));
  assert.equal(roles(screen).length, 1);
  assert(!screen.some(line => line?.includes('перезагрузку')), 'narrow widget truncates instead of wrapping');
  for (const id of ids) fs.writeFileSync(path.join(registry, id, 'exit.json'), '{"code":0}');
  await waitFor(s => roles(s).length === 0 && guard(s));
  assert.doesNotMatch(stderr + screen.join('\n'), /Failed to load|Error in extension|unexpected model request/i);
  console.log('Pi fullscreen TUI: three undelivered jobs, delivered live job excluded, distinct rows, stock footer, reload, one-line truncation at 30 columns, clear at zero' +
    (process.platform === 'win32' ? ', reused PID excluded while unrelated occupant remains alive' : ''));
} finally {
  child.kill();
  await closed;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
