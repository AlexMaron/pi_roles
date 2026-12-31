// node .pi/tests/roles-warm.mjs <Pi dist/cli.js>
// Real orchestrator RPC + local synthetic provider; the spawned worker is a
// deterministic JSONL/session fixture, not a model/Developer/agent run.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const launcher = path.resolve(process.argv[2] ?? "");
assert(fs.statSync(launcher).isFile());
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roles-warm-")));
const cwd = path.join(tmp, "work"), profile = path.join(tmp, "profile"), otherProfile = path.join(tmp, "other-profile");
const extensions = path.join(cwd, ".pi", "extensions"), agents = path.join(cwd, ".pi", "agents");
fs.mkdirSync(extensions, { recursive: true });
fs.mkdirSync(agents, { recursive: true });
fs.writeFileSync(path.join(agents, "developer.md"), "Fixture only.");
fs.copyFileSync(new URL("../extensions/roles.ts", import.meta.url), path.join(extensions, "roles.ts"));
fs.mkdirSync(path.join(cwd, ".pi", "lib"));
for (const name of ["roles-monitor.ts", "roles-brief.ts", "roles-work.ts", "roles-profiles.ts", "roles-shell.ts", "roles-worktree.ts", "roles-process.ts", "model-activity.ts","roles-stage.ts","goal-process.ts", "roles-live.ts"]) {
  fs.copyFileSync(new URL("../lib/" + name, import.meta.url), path.join(cwd, ".pi", "lib", name));
}
const gate = path.join(tmp, "release");
const wrapper = path.join(tmp, "test-launcher.mjs");
fs.writeFileSync(wrapper, `
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const args = process.argv.slice(2), arg = name => args[args.indexOf(name) + 1];
if (arg("--mode") === "rpc") {
  await import(${JSON.stringify(pathToFileURL(launcher).href)});
} else {
  assert.equal(arg("--mode"), "json");
  const file = arg("--session"), brief = fs.readFileSync(args.at(-1).slice(1), "utf8");
  const expected = brief.includes("EXPECT JUNIOR MEDIUM") ? ["gpt-6-luna", "medium"]
    : brief.includes("EXPECT JUNIOR LOW") ? ["gpt-6-luna", "low"]
    : brief.includes("EXPECT MIDDLE HIGH") ? ["gpt-6.2-sol", "high"] : ["gpt-6.2-sol", "low"];
  assert.equal(arg("--model"), "openai-codex/" + expected[0]);
  assert.equal(arg("--thinking"), expected[1]);
  assert.equal(arg("--agent-dir"), process.env.PI_CODING_AGENT_DIR);
  for (const flag of ["--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "-p"]) assert(args.includes(flag));
  const { SessionManager } = await import(${JSON.stringify(pathToFileURL(path.join(path.dirname(launcher), "index.js")).href)});
  const sm = SessionManager.open(file, undefined, process.cwd());
  const hasPrior = sm.getBranch().some(e => e.type === "message" && e.message.role === "user" && e.message.content.includes("prior-context-marker"));
  sm.appendMessage({ role: "user", content: brief, timestamp: Date.now() });
  console.log(JSON.stringify({ type: "agent_start" }));
  if (brief.includes("HOLD")) {
    for (let i = 0; i < 500 && !fs.existsSync(${JSON.stringify(gate)}); i++) await sleep(30);
    assert(fs.existsSync(${JSON.stringify(gate)}), "fixture timed out");
  }
  const message = { role: "assistant", api: "fixture", provider: "fixture", model: "local", stopReason: "stop", timestamp: Date.now(),
    content: [{ type: "text", text: "Статус: done\\n" + (hasPrior ? "saw prior context" : "fresh context") }] };
  sm.appendMessage(message);
  console.log(JSON.stringify({ type: "message_end", message }));
  console.log(JSON.stringify({ type: "agent_settled", aborted: false }));
}
`);
fs.writeFileSync(path.join(extensions, "fixture.ts"), `
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
export default function (pi) {
  pi.registerCommand("fixture-reload", { handler: async (_, ctx) => { await ctx.reload(); } });
  pi.registerProvider("fixture", {
    baseUrl: "http://127.0.0.1:1", apiKey: "fixture", api: "fixture-api",
    models: [{ id: "local", name: "Local test", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const latest = context.messages.findLast(m => m.role === "user");
      const text = typeof latest?.content === "string" ? latest.content : latest?.content?.map(b => b.text).join("") ?? "";
      const alreadyCalled = context.messages.at(-1)?.role === "toolResult";
      const params = text.startsWith("dispatch:") && !alreadyCalled ? JSON.parse(text.slice(9)) : undefined;
      const msg = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), stopReason: "pending", usage: { input: 0, output: 0, cacheRead: 0,
          cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      stream.push({ type: "start", partial: msg });
      if (params) {
        msg.content.push(...[params].flat().map((args, i) => ({ type: "toolCall", id: "fixture-" + msg.timestamp + "-" + i, name: "roles_dispatch", arguments: args })));
        msg.stopReason = "toolUse";
      } else {
        msg.content.push({ type: "text", text: "fixture ack" });
        msg.stopReason = "stop";
      }
      stream.push({ type: "done", reason: msg.stopReason, message: msg });
      stream.end();
      return stream;
    }
  });
}
`);

const dir = agentDir => path.join(agentDir, "goal-guard-roles", createHash("sha256").update(process.platform === "win32" ? cwd.toLowerCase() : cwd).digest("hex"));
const records = file => fs.readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
const receipts = file => records(file).filter(e => e.customType === "goal-guard-roles.completion").flatMap(e => e.details.jobIds);
function makeParent(name) {
  const file = path.join(tmp, `${name}.jsonl`), timestamp = new Date().toISOString();
  fs.writeFileSync(file, [
    { type: "session", version: 3, id: randomUUID(), timestamp, cwd },
    { type: "message", id: "fixture", parentId: null, timestamp, message: { role: "user", content: "Fixture", timestamp: Date.now() } },
  ].map(e => JSON.stringify(e) + "\n").join(""));
  return file;
}

const hosts = [];
function openHost(file, agentDir = profile) {
  const child = spawn(process.execPath, [wrapper, "--mode", "rpc", "--session", file, "--approve", "--offline", "--model", "fixture/local", "--no-mcp", "--tools", "roles_dispatch"], {
    cwd, env: { ...process.env, PI_ROLES_MODEL:'openai-codex/gpt-6.2-sol', PI_ROLES_JUNIOR_MODEL:'openai-codex/gpt-6-luna', PI_CODING_AGENT_DIR: agentDir }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true,
  });
  const events = [];
  let buffer = "";
  child.stdout.setEncoding("utf8").on("data", chunk => {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop();
    for (const line of lines) if (line.trim()) events.push(JSON.parse(line));
  });
  const send = value => child.stdin.write(JSON.stringify(value) + "\n");
  async function waitFor(predicate, since = 0) {
    for (let i = 0; i < 300 && child.exitCode === null; i++) {
      const found = events.slice(since).find(predicate);
      if (found) return found;
      await sleep(35);
    }
    assert.fail(`Missing event: ${JSON.stringify(events.slice(since).slice(-8)).slice(-5300)}`);
  }
  async function rpc(type, fields = {}) {
    const id = randomUUID();
    send({ id, type, ...fields });
    const response = await waitFor(e => e.id === id && e.type === "response");
    assert(response.success, JSON.stringify(response));
    return response.data;
  }
  async function dispatch(brief, { topic = "roles-test", profile: contextProfile = "project-author", error, double = false, ...options } = {}) {
    const from = events.length, args = { brief:{objective:brief}, criteria:[{input:'fixture',expected:'report'}], topic, profile: contextProfile, ...options };
    await rpc("prompt", { message: `dispatch:${JSON.stringify(double ? [args, args] : args)}` });
    await waitFor(e => e.type === "agent_settled", from);
    const results = events.slice(from).filter(e => e.type === "tool_execution_end" && e.toolName === "roles_dispatch");
    assert.equal(results.length, double ? 2 : 1);
    if (double) {
      assert.equal(results.filter(e => !e.isError).length, 1);
      assert.match(results.find(e => e.isError).result.content[0].text, /занята/);
      return results.find(e => !e.isError).result.details;
    }
    assert.equal(results[0].isError, !!error, JSON.stringify(results[0]));
    if (error) assert.match(results[0].result.content[0].text, error);
    else return results[0].result.details;
  }
  async function delivered(job, expected) {
    const notice = await waitFor(e => e.type === "message_end" && e.message?.customType === "goal-guard-roles.completion" && e.message.details.jobIds.includes(job.jobId));
    assert.match(notice.message.content, expected);
    await waitFor(e => e.type === "agent_settled", events.indexOf(notice));
  }
  async function openJob(id, config) {
    const from = events.length, call = randomUUID();
    send({ id: call, type: "prompt", message: "/roles" });
    const menu = await waitFor(e => e.method === "select", from);
    const value = menu.options.find(s => s.includes(id.slice(0, 8)));
    assert(value, JSON.stringify(menu));
    if (config) assert.match(value, config);
    send({ type: "extension_ui_response", id: menu.id, value });
    assert((await waitFor(e => e.type === "response" && e.id === call)).success);
    return (await rpc("get_state")).sessionFile;
  }
  async function manual(brief, select) {
    const from = events.length, call = randomUUID();
    send({ id: call, type: "prompt", message: `/roles start ${brief}` });
    const menu = await waitFor(e => e.method === "select", from);
    assert.deepEqual(menu.options, ["Middle · задано openai-codex/gpt-6.2-sol · low", "Middle · задано openai-codex/gpt-6.2-sol · medium",
      "Middle · задано openai-codex/gpt-6.2-sol · high", "Junior · задано openai-codex/gpt-6-luna · low", "Junior · задано openai-codex/gpt-6-luna · medium"]);
    send({ type: "extension_ui_response", id: menu.id, ...(select === undefined ? { cancelled: true } : { value: menu.options[select] }) });
    assert((await waitFor(e => e.type === "response" && e.id === call)).success);
    return events.slice(from);
  }
  async function close() {
    if (child.exitCode !== null) return;
    child.stdin.end();
    await new Promise(resolve => child.once("close", resolve));
  }
  const host = { rpc, dispatch, delivered, openJob, manual, close, events };
  hosts.push(host);
  return host;
}

try {
  const parent = makeParent("parent"), sibling = makeParent("sibling");
  const main = openHost(parent);
  const first = await main.dispatch("HOLD prior-context-marker", { double: true });
  assert.equal(first.sessionOwner, first.jobId);
  assert.deepEqual([first.level, first.configuredModel, first.physicalModel, first.routePolicy, first.reasoning], ["middle", "openai-codex/gpt-6.2-sol", null, null, "low"]);
  await main.dispatch("must not switch a running job", { level: "junior", reasoning: "medium", error: /занята/ });
  const ownerFile = path.join(dir(profile), first.sessionOwner, "session.jsonl");
  const observer = openHost(sibling);
  assert.equal((await observer.rpc("switch_session", { sessionPath: ownerFile })).cancelled, true);
  assert.equal(await observer.openJob(first.jobId), sibling);
  const firstFolder = path.dirname(ownerFile), firstMeta = path.join(firstFolder, "job.json");
  const readFirst = () => JSON.parse(fs.readFileSync(firstMeta, "utf8"));
  if (process.platform === "win32") {
    for (let i = 0; i < 100 && !readFirst().processStartFileTime; i++) await sleep(50);
    assert.match(readFirst().processStartFileTime ?? "", /^\d+$/, "new real process has an exact start pin");
    assert(readFirst().pidPublishedAt >= readFirst().created);
  }
  fs.writeFileSync(gate, "release");
  await main.delivered(first, /fresh context/);

  // Reuse a historical Middle without any of the three new fields.
  const { level: _level, model: _model, reasoning: _reasoning, ...historical } = readFirst();
  fs.writeFileSync(firstMeta, JSON.stringify(historical));
  // Isolated simulation of a historical worker whose exit record was lost and
  // whose PID has since been acquired by this unrelated fixture process.
  const old = new Date(Date.now() - 86_400_000), view = path.join(firstFolder, "view.json");
  const oldFile = (file, data) => { fs.writeFileSync(file, JSON.stringify(data)); fs.utimesSync(file, old, old); };
  if (process.platform === "win32") {
    fs.unlinkSync(path.join(firstFolder, "exit.json"));
    oldFile(firstMeta, { ...readFirst(), pid: process.pid, created: +old, pidPublishedAt: undefined, processStartFileTime: undefined });
    oldFile(view, { pid: process.pid });
    for (let i = 0; i < 3; i++) {
      const id = randomUUID(), folder = path.join(dir(profile), id);
      fs.mkdirSync(folder);
      oldFile(path.join(folder, "job.json"), { id, parent: path.join(tmp, "absent.jsonl"), brief: "Other historical job", pid: process.pid, created: +old });
    }
  }
  assert.equal(await observer.openJob(first.jobId, /Политика и reasoning неизвестны \(legacy\)/), ownerFile);
  await observer.rpc("prompt", { message: "/fixture-reload" });
  await main.dispatch("must not enter open session", { error: /занята/ });
  assert.equal((await observer.rpc("switch_session", { sessionPath: sibling })).cancelled, false);
  if (process.platform === "win32") oldFile(view, { pid: process.pid });
  fs.unlinkSync(gate);
  const second = await main.dispatch("HOLD Only the new task, not the prior transcript");
  assert.notEqual(first.jobId, second.jobId);
  assert.equal(second.sessionOwner, first.sessionOwner);
  assert.equal(second.reused, true);
  assert.equal(await observer.openJob(first.jobId), sibling); // Old job is done, but its owner is busy again.
  fs.writeFileSync(gate, "release");
  await main.delivered(second, /saw prior context/);
  const secondDir = path.join(dir(profile), second.jobId);
  assert(!fs.existsSync(path.join(secondDir, "session.jsonl")));
  for (const name of ["brief.md", "events.jsonl", "stderr.log", "exit.json", "job.json"]) assert(fs.existsSync(path.join(secondDir, name)));
  assert.doesNotMatch(fs.readFileSync(path.join(secondDir, "brief.md"), "utf8"), /prior-context-marker/);
  assert.equal(await main.openJob(second.jobId), ownerFile);
  await main.rpc("prompt", { message: "/roles back" });
  assert.equal((await main.rpc("get_state")).sessionFile, parent);
  const registered = () => fs.readdirSync(dir(profile)).filter(name => name.length === 36).length;
  const beforeInvalid = registered();
  const secondMeta = path.join(secondDir, "job.json"), secondJob = JSON.parse(fs.readFileSync(secondMeta, "utf8"));
  fs.writeFileSync(secondMeta, JSON.stringify({ ...secondJob, model: "unknown/model" }));
  await main.dispatch("do not silently reuse a corrupt model record", { error: /не подтверждает модель/ });
  fs.writeFileSync(secondMeta, JSON.stringify(secondJob));
  for (const input of [{ level: "senior" }, { reasoning: "xhigh" }, { level: null }, { reasoning: null }, { level: "junior", reasoning: "high" }, { model: "unexpected/model" }]) {
    await main.dispatch("must not launch", { ...input, error: /level|reasoning|high|model/i });
  }
  assert.equal(registered(), beforeInvalid);
  const switched = await main.dispatch("EXPECT JUNIOR MEDIUM", { level: "junior", reasoning: "medium" });
  assert.equal(switched.sessionOwner, first.sessionOwner);
  await main.delivered(switched, /saw prior context/);
  await main.dispatch("cannot inherit Junior with high", { reasoning: "high", error: /только Middle/ });
  assert.equal(registered(), beforeInvalid + 1);
  const inherited = await main.dispatch("EXPECT JUNIOR LOW");
  assert.deepEqual([inherited.sessionOwner, inherited.level, inherited.reasoning], [first.sessionOwner, "junior", "low"]);
  await main.delivered(inherited, /saw prior context/);
  const promoted = await main.dispatch("EXPECT MIDDLE HIGH", { level: "middle", reasoning: "high" });
  assert.equal(promoted.sessionOwner, first.sessionOwner);
  await main.delivered(promoted, /saw prior context/);
  const beforeManual = registered();
  await main.manual("Cancel this launch");
  assert.equal(registered(), beforeManual);
  const manual = await main.manual("EXPECT JUNIOR MEDIUM", 4);
  assert(manual.some(event => event.method === "notify" && event.message.includes("Junior · задано openai-codex/gpt-6-luna · medium · ответ не подтверждён")));
  const manualJob = fs.readdirSync(dir(profile)).filter(name => name.length === 36).map(id => JSON.parse(fs.readFileSync(path.join(dir(profile), id, "job.json"), "utf8")))
    .find(j => j.profile === "isolated" && j.brief === "EXPECT JUNIOR MEDIUM");
  assert(manualJob && manualJob.sessionOwner === manualJob.id && manualJob.level === "junior");
  await main.delivered({ jobId: manualJob.id }, /fresh context/);

  const foreign = await observer.dispatch("same topic from a different parent");
  assert.equal(foreign.sessionOwner, foreign.jobId);
  await observer.delivered(foreign, /fresh context/);
  const train = await main.dispatch("same topic but TRAIN author", { profile: "train-author" });
  assert.equal(train.sessionOwner, train.jobId);
  await main.delivered(train, /fresh context/);
  for (let i = 0; i < 2; i++) {
    const isolated = await main.dispatch(`independent fixture reading ${i}`, { profile: "isolated" });
    assert.equal(isolated.sessionOwner, isolated.jobId);
    await main.delivered(isolated, /fresh context/);
  }
  const txn = path.join(dir(profile), ".dispatch.lock");
  fs.mkdirSync(txn);
  await main.dispatch("another process is reserving", { error: /\.dispatch\.lock/ });
  fs.rmdirSync(txn);
  await main.rpc("prompt", { message: "/fixture-reload" });
  await sleep(800);
  assert.equal(receipts(parent).filter(id => id === first.jobId).length, 1);
  assert.equal(receipts(parent).filter(id => id === second.jobId).length, 1);
  assert(!receipts(parent).includes(foreign.jobId));
  await main.close();

  const differentProfile = openHost(parent, otherProfile);
  const third = await differentProfile.dispatch("same parent and topic, other Pi profile");
  assert.equal(third.sessionOwner, third.jobId);
  await differentProfile.delivered(third, /fresh context/);
  assert(fs.existsSync(path.join(dir(otherProfile), third.jobId, "session.jsonl")));
  assert(!fs.existsSync(path.join(dir(profile), third.jobId)));
  const slot={enabled:true,model:'openai-codex/gpt-6.2-sol',parallel:1,reasoning:'low'};
  const team={middle:slot,junior:{...slot,model:'openai-codex/gpt-6-luna'},senior:{...slot,enabled:false}};
  const saveTeam=()=>fs.writeFileSync(path.join(cwd,'.pi','roles-profiles.json'),JSON.stringify({active:'low',profiles:{low:team,middle:team,high:team}}));
  fs.writeFileSync(path.join(cwd,'.pi','project-safety.json'),JSON.stringify({stopDirectories:['.'],readOnlySessions:[]}));
  saveTeam();
  const phase=async(brief,extra={},owner)=>{
    const job=await differentProfile.dispatch(brief,{topic:'large-feature',level:'middle',taskId:'B',testCommand:'echo verified',files:['engine.py'],...extra});
    assert.equal(job.sessionOwner,owner??job.jobId);assert.equal(job.reused,!!owner);
    await differentProfile.delivered(job,owner?/saw prior context/:/fresh context/);return job.jobId;
  };
  const shared=await phase('prior-context-marker first contract');
  await differentProfile.rpc('prompt',{message:'/fixture-reload'});
  await phase('integration step',{files:['integration.py']},shared);
  await phase('correct integration',{files:['integration.py']},shared);
  await phase('independent review',{profile:'isolated'});
  await phase('separate TRAIN',{profile:'train-author'});
  await phase('different task',{taskId:'C'});
  await phase('EXPECT JUNIOR LOW prior-context-marker',{level:'junior'});
  await phase('EXPECT JUNIOR LOW correction',{level:'junior'});
  await phase('prior-context-marker return to Sol');
  slot.context='fresh';saveTeam();await phase('fresh override');
  console.log('LOW: shared Sol context across reload, stages and correction; fresh Junior, isolated, other task, TRAIN and Fresh override.');
  console.log("roles warm: legacy Middle low, same context across both model switches, inherited Junior low, six invalid tool inputs, manual picker/cancel, distinct jobs, receipts and isolation" +
    (process.platform === "win32" ? "; exact launch identity, reused PIDs release menu/view/4-job limit and warm dispatch" : ""));
} finally {
  if (!fs.existsSync(gate)) fs.writeFileSync(gate, "release");
  await Promise.all(hosts.map(host => host.close()));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
