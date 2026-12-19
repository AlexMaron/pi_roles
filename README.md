# Pi Roles

`/roles` lets a Pi orchestrator delegate work to background Developer sessions, see their progress without taking over their context, and receive completed reports. It runs without Goal Guard; the public `pi_goal_guard` integration is optional.

## Install and select a model

Use Pi 1.10.0 or later. From the target project root, copy the following files (Bash or Git Bash; set `src` to your checkout):

```sh
src=/path/to/pi_roles
for f in .pi/extensions/roles.ts .pi/lib/goal-process.ts .pi/lib/roles-process.ts \
         .pi/lib/roles-live.ts .pi/agents/developer.md .pi/bin/roles-pty/Program.cs \
         .pi/bin/roles-pty/RolesPty.csproj .pi/bin/roles-pty/linux.py; do
  mkdir -p "$(dirname "$f")"
  cp "$src/$f" "$f"
done
```

If using `pi_goal_guard`, replace its bundled `roles.ts` with this one and use the helpers from this release; don't load two copies. Start Pi in the trusted project and use a saved session. After the files change, run `/reload`.

Before starting Pi, set `PI_ROLES_MODEL` to the exact `provider/model` of an available, authenticated model. It must work in a child Pi without custom provider extensions. There is no default or fallback to the orchestrator model. `GG_ROLES_MODEL` is accepted when `PI_ROLES_MODEL` is unset. Changing models requires a new topic or an `isolated` assignment; warm reuse does not silently switch models.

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

Reports are delivered to their saved parent without opening Developer's session. Delivery is not acceptance. With public Goal Guard loaded, `roles_dispatch` can yield to its event-driven wait unless `keepWorking` is set. Windows checks process start identity to distinguish reused PIDs; elsewhere PID-only observations are conservative.

Developer processes run with your OS permissions and inherited environment. Profiles scope history reuse, not OS access. Only delegate authorized work in trusted projects, and keep credentials and private data out of briefs, titles, and clarifications.

Offline smoke from this checkout (build the host first on Windows):

```sh
node .pi/tests/roles-live-attach.mjs /path/to/node_modules/@earendil-works/pi-coding-agent/dist/cli.js
```
