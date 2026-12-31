# Pi Roles

`/roles` lets a Pi orchestrator delegate work to background Developer sessions, see their progress without taking over their context, and receive completed reports. It runs independently. Optional [Pi Plan](https://github.com/AlexMaron/pi_plan) integration uses the `work:control` and `work:restore` events. These replace the previous Goal Guard wait protocol.

## Install and select a model

Tested with Pi 1.12.0. For a global install, keep a single Git checkout in Pi's extensions directory. No wrapper or project copy is needed:

```sh
git clone https://github.com/AlexMaron/pi_roles.git ~/.pi/agent/extensions/roles
cd ~/.pi/agent/extensions/roles
# Subsequent updates: git pull --ff-only, then /reload in Pi.
```

Build the PTY host in this checkout. Global profiles live in the agent directory; `.pi/roles-profiles.json` and `.pi/agents/developer.md` in a project override the defaults. Existing project job histories and policies remain in place. Projects without a safety file use root stop markers in generic global mode. A private project-specific Roles entry takes precedence if present.

Alternatively, for project-only installation without the global checkout, copy these files from a checkout (Bash or Git Bash):

```sh
src=/path/to/pi_roles
for f in .pi/extensions/roles.ts .pi/lib/goal-process.ts .pi/lib/roles-process.ts \
         .pi/lib/roles-live.ts .pi/lib/model-activity.ts .pi/lib/roles-profiles.ts \
         .pi/lib/roles-shell.ts .pi/lib/roles-stage.ts .pi/lib/roles-work.ts \
         .pi/lib/roles-brief.ts .pi/lib/roles-monitor.ts .pi/lib/roles-worktree.ts \
         .pi/agents/developer.md .pi/bin/roles-pty/Program.cs \
         .pi/bin/roles-pty/RolesPty.csproj .pi/bin/roles-pty/linux.py; do
  mkdir -p "$(dirname "$f")"
  cp "$src/$f" "$f"
done
```

Load only one copy. Start Pi in a trusted project and use a saved session. After updating the files, run `/reload`. Do not replace existing project policies or local credentials.

For the single-model setup, set `PI_ROLES_MODEL` to an authenticated `provider/model` available in a child Pi. `GG_ROLES_MODEL` is accepted when unset. An optional `PI_ROLES_JUNIOR_MODEL` selects a separate Junior route. Use a new topic for a different task. No provider credentials are included in this repository.

## Team profiles

Use `/roles settings` to edit LOW, MIDDLE and HIGH independently. Select available models, reasoning, parallel limits and context for each enabled class. The presets include example model IDs; replace unavailable routes before dispatch. Save with Ctrl+S. `/roles profile low|middle|high` switches the active team without restarting running jobs. A saved `.pi/roles-profiles.json` takes precedence over the single-model setup.

Profiled workers check the project's local `.pi/project-safety.json`. For a new project with only root stop markers the schema is `{"stopDirectories":["."],"readOnlySessions":[]}`. Configure all actual stop directories and read-only sessions. Missing or invalid policy blocks profiled dispatch. Special device routes require separate project-specific grants and runner files; none are supplied or required for coding.

- **Fresh** starts each assignment in a new session. **Shared task** retains context for sequential steps of one compatible topic after the previous receipt. The implicit default is Shared task for Sol 6.2 and Fresh otherwise. Use `isolated` for independent reviews.
- Supply `files` including tests, `criteria` and `testCommand`. Parallel assignments require different topics and disjoint file lists. The registry checks reservations under lock; native `edit` and `write` enforce the declared paths. Workers share the checkout unless `.pi/roles-worktree.json` selects a Git subdirectory (e.g. `{"repo":"project"}`). In this mode, inspect the reported files with `roles_worktree review` and accept only the reviewed tree hash. Shell preflight is not a sandbox.
- `keepWorking:true` lets the orchestrator dispatch another independent assignment. With spare capacity, `soloReason` can explain why no other branch is ready. A report is not acceptance.

### Structured dispatch

Use a JSON object for `brief`, not a string, on ordinary dispatch, corrections and queue preparation. Example tool arguments:

```json
{"topic":"clamp","profile":"project-author","workKind":"primary","level":"junior","brief":{"objective":"Clamp negative sizes to zero","constraints":["Preserve positive sizes"]},"files":["size.py","test_size.py"],"criteria":[{"input":"size=-1","expected":"0"}],"testCommand":"python -m pytest test_size.py"}
```

Optional brief fields: `interface` (function, inputs, output), `dataFlow` (ordered call and/or condition with result), `reuse`, `testFixtures` (file and symbols), `constraints`, `testGuidance`. Criteria can include `precondition`. Roles validates and renders the document for the worker. Use `/roles queue` to inspect prepared work; launch/drop without resending the document. `/roles off` affects only this saved session. The worker monitor reports repeated calls or prolonged tool silence and preserves partial work on a detected loop.

## Native terminals

**Windows:** use a ConPTY-capable Windows installation (Windows 10 1809 or later) with the .NET 6 SDK and runtime. From the target project root, build the small host; there are no external NuGet packages:

```sh
dotnet build .pi/bin/roles-pty/RolesPty.csproj -c Release
```

**Linux:** use `python3` on `PATH` with its standard library, a working `/dev/pts`, `/proc`, and writable `/tmp`. There is no build step. Check from the target project root:

```sh
python3 -I .pi/bin/roles-pty/linux.py --check
```

Neither host requires tmux. Without a usable host, new assignments run in JSON mode with no interactive attachment; an already running assignment is not migrated. A failed PTY launch is not retried as a second assignment.

## Use

- `/roles start <brief>` starts a clean Developer after confirmation. `roles_dispatch({topic, profile, brief, shortTitle?, keepWorking?})` is the orchestrator tool for authorized delegation. `project-author` and `scoped-author` can reuse a free matching session from the same parent after report delivery; `isolated` always starts clean. `shortTitle` is a short non-sensitive label for the active-work line.
- From the idle trusted parent TUI, run `/roles` and press **Enter** on an active PTY Developer. Pi attaches to the existing interactive Developer in the same terminal. **Enter** inside Developer sends a message through Pi's normal queue. **Ctrl+]** detaches without interrupting the worker; enter again through `/roles`. Worker exit restores the parent automatically. **Esc** is Pi's interrupt, not detach. Only one client can attach at a time.
- For an active JSON job, Enter offers read-only history or waiting until the session is free. In history, **↑/↓**, **PgUp/PgDn**, **Home**, and **End** scroll or resume following the tail; **A** toggles full `edit` arguments/results. **Esc** returns to the list; **O** goes back. `/roles enter` opens a session after a readiness notice; `/roles cancel-entry` cancels that wait. Enter on a completed job opens its session only when no active owner holds it. RPC offers status, not a live terminal.
- **M** from the list or read-only view (or `/roles main`) selects another saved main session in this project. `/roles back` returns from an opened Developer session to its orchestrator. Main-session ownership is detectable only when the other Pi has loaded this extension.
- `roles_steer({jobId, message})` queues a clarification for the exact active job, not its `sessionOwner`. The worker picks it up at a turn boundary. `queued` is not receipt; the final notice distinguishes messages recorded in the worker session from unconfirmed ones. An old worker started without the handler cannot be steered.

Reports are delivered to their saved parent without opening Developer's session. Delivery is not acceptance. For a Plan-owned assignment, delivery while its controller is inactive persists the report without waking the model. Resume Plan explicitly. Windows checks process start identity to distinguish reused PIDs; elsewhere PID-only observations are conservative.

Developer processes run with your OS permissions and inherited environment. Profiles scope history reuse, not OS access. Only delegate authorized work in trusted projects, and keep credentials and private data out of briefs, titles, and clarifications.

Offline smoke from this checkout (build the host first on Windows):

```sh
cli=/path/to/node_modules/@earendil-works/pi-coding-agent/dist/cli.js
node --test .pi/tests/roles-*.test.mjs
node .pi/tests/roles-warm.mjs "$cli"
node .pi/tests/roles-notify.mjs "$cli" # optionally append the pi_plan checkout path
node .pi/tests/roles-live-attach.mjs "$cli"
```
