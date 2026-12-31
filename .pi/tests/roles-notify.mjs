// node .pi/tests/roles-notify.mjs <path-to-pi-launcher.js>
// Real Pi RPC + local synthetic provider, in a temporary cwd/profile. No Developer process.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const launcher = path.resolve(process.argv[2] ?? "");
assert(fs.statSync(launcher).isFile(), "provide a Pi JavaScript launcher path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roles-notify-"));
const cwd = path.join(fs.realpathSync(tmp), "workspace");
const profile = path.join(tmp, "profile");
const root = path.join(profile, "goal-guard-roles", createHash("sha256").update(process.platform === "win32" ? cwd.toLowerCase() : cwd).digest("hex"));
const extensions = path.join(cwd, ".pi", "extensions");
fs.mkdirSync(extensions, { recursive: true });
fs.copyFileSync(new URL("../extensions/roles.ts", import.meta.url), path.join(extensions, "roles.ts"));
fs.mkdirSync(path.join(cwd, ".pi", "lib"));
for (const name of ["roles-monitor.ts", "roles-brief.ts", "roles-work.ts", "roles-profiles.ts", "roles-shell.ts", "roles-worktree.ts", "roles-process.ts", "model-activity.ts","roles-stage.ts","goal-process.ts", "roles-live.ts"]) {
  fs.copyFileSync(new URL("../lib/" + name, import.meta.url), path.join(cwd, ".pi", "lib", name));
}
fs.writeFileSync(path.join(extensions, "fixture.ts"), `
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
export default function (pi) {
  pi.registerCommand("fixture-reload", { handler: async (_, ctx) => { await ctx.reload(); } });
  pi.registerProvider("fixture", {
    baseUrl: "http://127.0.0.1:1", apiKey: "not-a-secret", api: "fixture-api",
    models: [{ id: "local", name: "Local test", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const msg = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), stopReason: "pending", usage: { input: 0, output: 0, cacheRead: 0,
          cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      const latest = context.messages.findLast(m => m.role === "user");
      const prompt=JSON.stringify(context.messages);
      const text = prompt.includes('Пользователь явно выполнил /plan resume') && prompt.includes('git status: рабочая копия чистая') ? 'fixture saw resume '+prompt.match(/HEAD, время коммита\\) ([a-f0-9]+)/)?.[1] : JSON.stringify(latest?.content).includes("Завершение Developer") ? "fixture saw completion" : "fixture ordinary turn";
      stream.push({ type: "start", partial: msg });
      setTimeout(() => {
        msg.content.push({ type: "text", text });
        msg.stopReason = "stop";
        stream.push({ type: "done", reason: "stop", message: msg });
        stream.end();
      }, JSON.stringify(latest?.content).includes("hold-ordinary-turn") ? 1800 : 10);
      return stream;
    }
  });
}
`);

const jsonl = records => records.map(e => JSON.stringify(e) + "\n").join("");
function session(name) {
  const file = path.join(tmp, `${name}.jsonl`);
  const timestamp = new Date().toISOString();
  fs.writeFileSync(file, jsonl([
    { type: "session", version: 3, id: randomUUID(), timestamp, cwd },
    { type: "message", id: "fixture", parentId: null, timestamp, message: { role: "user", content: "Test session", timestamp: Date.now() } },
  ]));
  return file;
}
const parent = session("parent"), sibling = session("sibling");
const assistant = (text, stopReason = "stop", extra = []) => ({
  type: "message_end", message: { role: "assistant", stopReason, content: [
    { type: "thinking", thinking: "PRIVATE_THINKING" }, { type: "text", text }, ...extra,
  ] },
});
const start = { type: "agent_start" }, settled = { type: "agent_settled", aborted: false };
let created = Date.now();
function job(name, events, { owner = parent, parentSessionId, topic, shortTitle, publicTask, pid = process.pid, trailing = "" } = {}) {
  const id = randomUUID(), folder = path.join(root, id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "events.jsonl"), jsonl(events) + trailing);
  fs.writeFileSync(path.join(folder, "job.json"), JSON.stringify({ id, parent: owner, parentSessionId, topic, shortTitle, publicTask, brief: name, pid, created: ++created }));
  return { id, exit(result = { code: 0, signal: null }) { fs.writeFileSync(path.join(folder, "exit.json"), JSON.stringify(result)); } };
}

const child = spawn(process.execPath, [launcher, "--mode", "rpc", "--session", parent, "--approve", "--offline", "--model", "fixture/local", "--no-mcp", "--no-tools"], {
  cwd, env: { ...process.env, PI_CODING_AGENT_DIR: profile }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true,
});
let buffer = "";
const events = [];
child.stdout.setEncoding("utf8").on("data", chunk => {
  const lines = (buffer + chunk).split("\n");
  buffer = lines.pop();
  for (const line of lines) if (line.trim()) events.push(JSON.parse(line));
});
const send = data => child.stdin.write(JSON.stringify(data) + "\n");
async function waitFor(predicate, since = 0) {
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    const event = events.slice(since).find(predicate);
    if (event) return event;
    await sleep(50);
  }
  assert.fail(`Expected event missing: ${JSON.stringify(events.slice(since).slice(-12)).slice(-4000)}`);
}
async function rpc(type, fields = {}) {
  const id = randomUUID();
  send({ type, id, ...fields });
  const event = await waitFor(e => e.type === "response" && e.id === id);
  assert(event.success, JSON.stringify(event));
  return event.data;
}
const switchTo = async file => {
  assert.equal((await rpc("switch_session", { sessionPath: file })).cancelled, false);
  assert.equal((await rpc("get_state")).sessionFile, file);
};
const receipt = (e, id) => e.type === "message_end" && e.message?.customType === "goal-guard-roles.completion" && e.message.details.jobIds.includes(id);
async function delivered(job, expected, since) {
  const event = await waitFor(e => receipt(e, job.id), since);
  const text = event.message.content;
  assert.equal(event.message.display, true);
  assert.match(text, expected);
  assert.doesNotMatch(text, /PRIVATE_THINKING|PRIVATE_TOOL|PARTIAL_RECORD/);
  const startIndex = events.indexOf(event);
  assert(events.slice(since, startIndex).some(e => e.type === "agent_start"));
  await waitFor(e => e.type === "message_end" && e.message?.content?.[0]?.text === "fixture saw completion", startIndex);
  await waitFor(e => e.type === "agent_settled", startIndex);
}
const noticesOnDisk = file => fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse).filter(e => e.customType === "goal-guard-roles.completion").flatMap(e => e.details.jobIds);

const isRolesWidget = e => e.method === "setWidget" && e.widgetKey === "roles";
async function widget(text, since = 0) {
  const event = await waitFor(e => isRolesWidget(e) && e.widgetLines?.[0] === text, since);
  assert.equal(event.widgetPlacement, "belowEditor");
  assert.deepEqual(event.widgetLines, text === undefined ? undefined : [text]);
}

try {
  job("different parent ID at same path", [], { parentSessionId: randomUUID(), topic: "foreign" });
  await rpc("get_state");
  await sleep(800);
  assert(!events.some(isRolesWidget), "zero active in this session; no widget for mismatched parent ID");

  const legacy = `ID: ${randomUUID()} Session owner: ${randomUUID()} Topic: ignored-topic Profile: isolated TASK-42 — Задача: Проверить доставку отчёта. Продолжение не для подвала.`;
  const done = job(legacy, [start, assistant("**DONE**\nОтчёт: граница 🚀"),
    { type: "agent_end", messages: [{ role: "toolResult", content: "PRIVATE_TOOL".repeat(150_000) }] }, settled]);
  // Settled but still running: show the legacy brief summary; deliver only after exit.
  await widget("Developer: 1 · Проверить доставку отчёта · ответ не подтверждён");
  assert(!events.some(e => receipt(e, done.id)));
  const a = job("Сверить историю", [start, assistant("Status: done\nFixture proposal, not applied."), settled], { topic: "roles-test", shortTitle: "Bearer Fake Fixture", publicTask: {module:'fixture.py',operation:'patch',criterion:'fixture',packetSHA256:'0'.repeat(64)} });
  const b = job("Открыть D:\\Fixture\\example.ini", [start, assistant("done"), settled], { shortTitle: "Проверить восстановление после остановки" });
  const several = "Developer: 3 · Проверить восстановлен… · ответ не подтверждён, Сверить историю · ответ не подтверждён +1";
  await widget(several);
  await sleep(800);
  assert.equal(events.filter(e => isRolesWidget(e) && e.widgetLines?.[0] === several).length, 1, "no unchanged widget repaints");
  const finishFrom = events.length;
  done.exit(); a.exit(); b.exit();
  await widget(undefined, finishFrom);
  await delivered(done, /\ndone\n.*\*\*DONE\*\*\nОтчёт: граница 🚀/, finishFrom);
  await delivered(a, /предложение для приёмки · правки не внесены, тесты не запускались\nFixture proposal/, finishFrom);
  await delivered(b, /\ndone\n/, finishFrom);

  // These registry rows describe no actual process or report. Drop each after
  // observing the conservative fallback instead of triggering delivery.
  for (const brief of ["Прочитать D:\\Fixture\\private.txt", "Проверить ./foo/bar", "Look at private.txt",
    "Use password Do Not Display", "Use sk_fake_AbCdEf123456", "Use sk-live-example", "Проверить deadbeef",
    "Проверить \u001b[31mскрытое", "Проверить \u202eскрытое", randomUUID(), "a1b2c3d4", "internal-topic"]) {
    const from = events.length;
    const unsafe = job(brief, [], { topic: "should-not-be-shown" });
    await widget("Developer: 1 · задача выполняется · ответ не подтверждён", from);
    const removeFrom = events.length;
    fs.rmSync(path.join(root, unsafe.id), { recursive: true });
    await widget(undefined, removeFrom);
  }

  const menuFrom = events.length;
  const menuId = randomUUID();
  send({ type: "prompt", id: menuId, message: "/roles" });
  const menu = await waitFor(e => e.method === "select", menuFrom);
  const blocked = job("open menu", [start, assistant("Статус: blocked\nНе хватает входов."), settled]);
  blocked.exit();
  await delivered(blocked, /\nblocked\n/, menuFrom);
  assert(!events.some(e => e.id === menuId)); // User has not answered the menu.
  send({ type: "extension_ui_response", id: menu.id, cancelled: true });
  await waitFor(e => e.id === menuId);

  await switchTo(sibling);
  const noGain = job("parent inactive", [start, assistant("TASK-01 — no_gain\nНет улучшения."), settled]);
  noGain.exit();
  await sleep(850);
  assert.deepEqual(noticesOnDisk(sibling), []);
  assert.deepEqual(noticesOnDisk(parent), [done.id, a.id, b.id, blocked.id]);
  const resumeFrom = events.length;
  await switchTo(parent);
  await delivered(noGain, /\nno_gain\n/, resumeFrom);

  const reloadFrom = events.length;
  const aborted = job("aborted", [start, assistant("PRIVATE_TOOL", "aborted"), { type: "agent_settled", aborted: true }]);
  // A terminated dummy Node process simulates a dead PID with no exit.json.
  const dead = spawnSync(process.execPath, ["-e", "process.exit(1)"], { windowsHide: true });
  assert.equal(dead.status, 1);
  const orphan = job("disappeared", [start, assistant("PRIVATE_TOOL"), start,
    assistant("PRIVATE_TOOL", "toolUse", [{ type: "toolCall" }])],
    { pid: dead.pid, trailing: JSON.stringify(assistant("PARTIAL_RECORD")) });
  await rpc("prompt", { message: "/fixture-reload" });
  aborted.exit({ code: 130 });
  await delivered(aborted, /\nabort ·/, reloadFrom);
  await delivered(orphan, /\nнет отчёта ·/, reloadFrom);
  await rpc("prompt", { message: "/fixture-reload" });
  await sleep(850);

  const busyFrom = events.length;
  await rpc("prompt", { message: "hold-ordinary-turn" });
  await waitFor(e => e.type === "agent_start", busyFrom);
  const afterBusy = job("while parent is busy", [start, assistant("Статус: done"), settled]);
  afterBusy.exit();
  const endBusy = await waitFor(e => e.type === "agent_settled", busyFrom);
  assert(!events.slice(0, events.indexOf(endBusy)).some(e => receipt(e, afterBusy.id)));
  await delivered(afterBusy, /\ndone\n/, busyFrom);

  const ids = [done, a, b, blocked, noGain, aborted, orphan, afterBusy].map(j => j.id);
  if (process.platform === "win32") {
    const from = events.length;
    const recycled = job("Проверить устаревший отчёт", [start, assistant("Статус: blocked"), settled]);
    const folder = path.join(root, recycled.id), meta = path.join(folder, "job.json");
    const old = new Date(Date.now() - 86_400_000);
    const legacy = JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, "utf8")), created: +old });
    fs.writeFileSync(meta, legacy);
    fs.utimesSync(meta, old, old);
    await delivered(recycled, /\nblocked\n.*Нет exit\.json/s, from);
    process.kill(process.pid, 0); // The unrelated occupant is still alive.
    assert.equal(fs.readFileSync(meta, "utf8"), legacy);
    assert(!fs.existsSync(path.join(folder, "exit.json")));
    await rpc("prompt", { message: "/fixture-reload" });
    await sleep(2000);
    ids.push(recycled.id);
    console.log("legacy reused PID: existing occupant remains alive; report delivered once, no registry rewrite or invented exit");
  }
  const parentId=JSON.parse(fs.readFileSync(parent,'utf8').split('\n')[0]).id;
  const interim=e=>e.type==='message_end'&&e.message?.customType==='goal-guard-roles.auto-compact';
  function compactFixture(controlled=false){
    const j=job('compact fixture',[start,assistant('done'),settled],{parentSessionId:parentId,topic:'fixture-split'});
    const meta=path.join(root,j.id,'job.json');
    fs.writeFileSync(meta,JSON.stringify({...JSON.parse(fs.readFileSync(meta)),split:true,extension:'fixture.ts',controlled}));
    const note={job:j.id,entry:randomUUID(),reason:'threshold',tokensBefore:83000};
    const file=path.join(root,j.id,'auto-compact.jsonl');
    fs.writeFileSync(file,jsonl([{...note,entry:'other',job:randomUUID()},{...note,entry:'manual',reason:'manual'},note,note]));
    ids.push(j.id);return {...j,file,note};
  }
  const pairFrom=events.length;
  function splitJob(topic,session=parentId){
    const j=job(topic,[start,assistant('done'),settled],{parentSessionId:session,topic});
    const file=path.join(root,j.id,'job.json');
    fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file)),split:true,profile:'project-author',files:[topic+'.py']}));
    if(session===parentId)ids.push(j.id);
    return j;
  }
  const peer=splitJob('still-active'),firstPart=splitJob('first-part'),foreignPeer=splitJob('not-this-session',randomUUID());
  firstPart.exit();await delivered(firstPart,/Не жди соседнего отчёта.*still-active\.py/,pairFrom);
  const peerNotice=events.find(e=>receipt(e,firstPart.id)).message.content;
  assert(peerNotice.includes(peer.id));assert(!peerNotice.includes(foreignPeer.id));
  assert(!events.some(e=>receipt(e,peer.id)));
  peer.exit();await delivered(peer,/две независимые части.*keepWorking:true/,pairFrom);
  foreignPeer.exit();
  const stalled=splitJob('stalled'),stallFrom=events.length;
  fs.writeFileSync(path.join(root,stalled.id,'tool-stall.json'),JSON.stringify({jobId:stalled.id,first:1,last:8}));
  const stall=e=>e.type==='message_end'&&e.message?.customType==='goal-guard-roles.auto-compact.stall';
  const warning=await waitFor(stall,stallFrom);
  assert.equal(warning.message.details.passive,true);assert.equal(warning.message.details.jobId,stalled.id);
  await sleep(1400);assert(!events.slice(stallFrom).some(e=>e.type==='agent_start'||receipt(e,stalled.id)));
  assert.equal(events.filter(stall).length,1);
  fs.writeFileSync(path.join(root,stalled.id,'tool-quiet.json'),'{}');
  const quiet=await waitFor(e=>stall(e)&&e.message.details.quiet,stallFrom);
  assert.match(quiet.message.content,/5 минут/);assert(quiet.message.details.passive);
  await sleep(1300);assert.equal(events.filter(stall).length,2);
  assert(!events.slice(stallFrom).some(e=>e.type==='agent_start'||receipt(e,stalled.id)));
  fs.writeFileSync(path.join(root,stalled.id,'tool-quiet.json'),JSON.stringify({tool:'bash',at:Date.now()-301000}));
  const alarm=await waitFor(e=>stall(e)&&e.message.details.prolonged,stallFrom);
  assert.equal(alarm.message.details.workId,stalled.id);assert(alarm.message.details.interim);assert.match(alarm.message.content,/без обновлений/);
  assert(events.slice(stallFrom).some(e=>e.type==='agent_start'));assert(!events.some(e=>receipt(e,stalled.id)));
  await sleep(1500);assert.equal(events.filter(stall).length,3);
  stalled.exit();await delivered(stalled,/done/,stallFrom);
  const testLoop=splitJob('pytest-cycle'),testFrom=events.length;
  fs.writeFileSync(path.join(root,testLoop.id,'post-compact-stop.json'),JSON.stringify({kind:'tests',passed:117,repeats:6,seconds:123,errors:0}));
  testLoop.exit();await delivered(testLoop,/Автоостановка после успешных повторов.*\n[\s\S]*6 раз по 117 passed/,testFrom);
  assert(events.find(e=>receipt(e,testLoop.id)).message.details.loopStopped);
  const fromCompact=events.length,live=compactFixture();
  const alert=await waitFor(interim,fromCompact);
  assert.equal(alert.message.details.interim,true);assert.equal(alert.message.details.jobId,live.id);
  assert.deepEqual(alert.message.details.entries,[live.note.entry]);
  assert.match(alert.message.content,/83000.*декомпозируй.*indivisible.*Sol 6.2/);
  assert(!events.some(e=>receipt(e,live.id)));
  await waitFor(e=>e.type==='agent_settled',events.indexOf(alert));
  await rpc('prompt',{message:'/fixture-reload'});await sleep(1400);
  assert.equal(events.filter(interim).length,1);
  const fromOverflow=events.length;
  fs.appendFileSync(live.file,jsonl([{...live.note,entry:randomUUID(),reason:'overflow'}]));
  const overflow=await waitFor(interim,fromOverflow);assert.match(overflow.message.content,/overflow/);
  await waitFor(e=>e.type==='agent_settled',events.indexOf(overflow));
  live.exit();await delivered(live,/\ndone\n/,fromCompact);
  const fromLate=events.length;const late=compactFixture();late.exit();
  await delivered(late,/автосжатие контекста.*83000/,fromLate);
  assert.equal(events.filter(interim).length,2);
  console.log('Auto-compact: live threshold and overflow, no duplicate on reload, separate final receipt and late delivery verified.');
  const passiveFrom=events.length,paused=compactFixture(true);
  const pausedAlert=await waitFor(e=>interim(e)&&e.message.details.jobId===paused.id,passiveFrom);
  assert.match(pausedAlert.message.content,/без продолжения/);paused.exit();
  const saved=await waitFor(e=>receipt(e,paused.id),passiveFrom);
  assert.equal(saved.message.details.passive,true);assert.match(saved.message.content,/без запуска оркестратора/);
  assert.doesNotMatch(saved.message.content,/прими решение|выдай обе/);
  assert(!events.slice(passiveFrom).some(e=>e.type==='agent_start'));
  await rpc('prompt',{message:'/fixture-reload'});await sleep(1400);
  assert.equal(events.filter(e=>receipt(e,paused.id)).length,1);
  console.log('Managed job without active controller: compact and receipt delivered once without model wake.');
  // Optional third argument: a checkout of pi_plan.
  if(process.argv[3]){
  const {pathToFileURL}=await import('node:url');
  const planDir=path.resolve(process.argv[3]);
  const {ProjectStore}=await import(pathToFileURL(path.join(planDir,'store.ts')).href);
  const {initial,publish}=await import(pathToFileURL(path.join(planDir,'core.ts')).href);
  const managed=splitJob('reload-during-wait');
  const state=publish(initial('fixture'),{kind:'plan',architecture:'fixture',tasks:[{id:'A',after:[],result:'fixture',method:'inspect',criterion:'test',why:'fixture'}]});
  state.recovery={items:[{session:parentId,task:'A',id:managed.id,topic:'reload-during-wait',label:'test',phase:'sent'}]};
  const store=new ProjectStore(cwd);store.acquire();try{store.save(state,'start',{});}finally{store.release();}
  fs.cpSync(planDir,path.join(extensions,'plan'),{recursive:true,filter:f=>f===planDir||f.endsWith('.ts')});
  const joined=events.length;
  await rpc('prompt',{message:'/fixture-reload'});await rpc('prompt',{message:'/plan resume'});
  const snapshot=()=>JSON.parse(fs.readFileSync(path.join(cwd,'.pi','plan','plan.json'))).state;
  await sleep(400);assert(snapshot().recovery.wait);
  assert.match(fs.readFileSync(path.join(cwd,'.pi','plan','diagnostics.jsonl'),'utf8'),/"operation":"resume"/);
  await rpc('prompt',{message:'/fixture-reload'});managed.exit();
  const managedReceipt=await waitFor(e=>receipt(e,managed.id),joined);assert.equal(managedReceipt.message.details.passive,true);
  assert.equal(snapshot().recovery.items[0].phase,'sent');
  assert(!events.slice(joined).some(e=>e.type==='agent_start'));
  console.log('Plan + Roles: restored wait without model; reload during legacy job → passive durable receipt.');
  const repo=path.join(cwd,'project');fs.mkdirSync(repo);
  const git=(...args)=>{const r=spawnSync('git',['-C',repo,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
  git('init','-q');git('-c','user.name=test','-c','user.email=test@localhost','commit','--allow-empty','-qm','checkpoint');
  fs.writeFileSync(path.join(cwd,'.pi','roles-worktree.json'),JSON.stringify({repo:'project'}));
  const explicit=events.length;await rpc('prompt',{message:'/plan resume'});
  const expected='fixture saw resume '+git('rev-parse','HEAD');
  await waitFor(e=>e.type==='message_end'&&e.message?.content?.[0]?.text===expected,explicit);
  await waitFor(e=>e.type==='agent_settled',explicit);await rpc('prompt',{message:'/plan stop'});
  assert.equal(snapshot().recovery.items[0].phase,'review');assert.equal(snapshot().paused,true);
  console.log('Plan + Roles: explicit resume and actual repository HEAD reached the offline executor.');
  }
  assert.deepEqual(noticesOnDisk(parent).sort(), ids.sort());
  for (const id of ids) assert.equal(events.filter(e => receipt(e, id)).length, 1);
  assert(!events.some(e => e.type === "extension_error" || e.method === "confirm"));
  assert(!events.some(e => e.method === "setStatus" && e.statusKey === "roles"), "no duplicate in footer statuses");
  assert(events.filter(isRolesWidget).every(e => !e.widgetLines || !/[\u001b\u202e]/.test(e.widgetLines[0])));
  console.log("roles widget: 0/1/3, legacy brief, shortTitle, privacy fallback, compact descriptions, exit clear and parent isolation");
  console.log("roles delivery: real RPC; menu open/closed, idle/busy, session switch, reload, oversized event, abort, orphan, dedup; synthetic provider only");
} finally {
  child.stdin.end();
  if (child.exitCode === null) await new Promise(resolve => child.once("close", resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
}
