# Pi Roles

`/roles` lets a Pi orchestrator delegate work to background Developer sessions, see their progress without taking over their context, and receive completed reports. It runs without Goal Guard; the public `pi_goal_guard` integration is optional.

## Install and select a model

Use Pi 1.10.0 or later. Copy `.pi/extensions/roles.ts`, `.pi/lib/goal-process.ts`, `.pi/lib/roles-process.ts` and `.pi/agents/developer.md` into the same paths in your project. If using `pi_goal_guard`, replace its bundled `roles.ts` with this one and use the helpers from this release; don't load two copies. Start Pi in the trusted project and use a saved session. After the files change, run `/reload`.

Before starting Pi, set `PI_ROLES_MODEL` to the exact `provider/model` of an available, authenticated model. It must work in a child Pi without custom provider extensions. There is no default or fallback to the orchestrator model. `GG_ROLES_MODEL` is accepted when `PI_ROLES_MODEL` is unset. Changing models requires a new topic or an `isolated` assignment; warm reuse does not silently switch models.

## Use

- `/roles start <brief>` starts a clean Developer after confirmation. `roles_dispatch({topic, profile, brief, shortTitle?, keepWorking?})` is the orchestrator tool for authorized delegation. `project-author` and `scoped-author` can reuse a free matching session from the same parent after report delivery; `isolated` always starts clean. `shortTitle` is a short non-sensitive label for the active-work line.
- `/roles` lists assignments. **Enter** on an active Developer opens a live read-only TUI view of visible messages, tool calls and text results. **↑/↓**, **PgUp/PgDn**, **Home**, and **End** scroll or return to the live tail. **A** toggles full `edit` arguments and results. **Esc** returns to the list; **O** goes back. Enter on a completed job opens its session only if no active owner holds it. The RPC menu offers status, not the live TUI view.
- **M** from the list or live view (or `/roles main`) selects another saved main session in this project. `/roles back` returns from an opened Developer session to its orchestrator. Main-session ownership is detectable only when the other Pi has loaded this extension.
- `roles_steer({jobId, message})` queues a clarification for the exact active job, not its `sessionOwner`. The worker picks it up at a turn boundary. `queued` is not receipt; the final notice distinguishes messages recorded in the worker session from unconfirmed ones. An old worker started without the handler cannot be steered.

Reports are delivered to their saved parent without opening Developer's session. Delivery is not acceptance. With public Goal Guard loaded, `roles_dispatch` can yield to its event-driven wait unless `keepWorking` is set. Windows checks process start identity to distinguish reused PIDs; elsewhere PID-only observations are conservative.

Developer processes run with your OS permissions and inherited environment. Profiles scope history reuse, not OS access. Only delegate authorized work in trusted projects, and keep credentials and private data out of briefs, titles, and clarifications.
