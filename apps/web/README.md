# @maocode/web

The maocode web UI: a Foldkit application whose views are plugin-style contributions. Each view is a `foldkit-bundle` Bundle with a `foldkit-surface` Surface; the shell composes them, and every read and write is a kernel operation over one `@maocode/transport` WebSocket. There is no REST layer and no UI state outside the Foldkit Model.

## Run

```sh
MAOCODE_SCRIPTED_MODEL=apps/web/.runtime/turns.json pnpm --filter @maocode/web run dev
# prints: READY {"url":"http://127.0.0.1:5173","wsUrl":"ws://127.0.0.1:...","home":"..."}

# With flags (pnpm's `--` reaches effect/cli as a positional, so call node directly):
node apps/web/src/dev.ts --port 0 --server-port 0 --home /tmp/maocode-web --project "$PWD"
```

1. `--home <dir>` (default `apps/web/.runtime/home`) is the installation home: config, SQLite, plugin history. The entry writes `<home>/config.json` on every start with a free transport port, the dev token reference, the local participant (`web-dev`, human) and the exposed operations; it never touches your real `~/.maocode`. A home whose `config.json` is not a web-dev config (it lacks `secret:WEB_DEV_TOKEN`) is refused rather than overwritten: pass a dev home, or remove that file if it is disposable.
2. `--server-port <n>` pins the transport port (default `0`: free port). `--port <n>` pins the Vite port (default 5173).
3. `--project <dir>` reads that project's `.maocode/` config and plugin directory; omitted means no project.
4. `--token <value>` replaces the generated token. The token reaches the page through a `<meta name="maocode-token">` tag, never through a URL or a proxy hop; the page is loopback-only like the transport.

`MAOCODE_SCRIPTED_MODEL` points at a JSON script of model turns (`[{ "text": ["..."] }, ...]` or `{ "turns": [...] }`; fields `text`, `reasoning`, `toolCalls`, `usage`, `fail`). It loads the real scripted provider, so the app exercises the production `models.invoke` path without an API key and the dev agent's default model becomes `scripted/default`. Without it, models are loaded but no provider is configured, so `agent.run` fails with a recovery message in the thread view.

The dev app also loads a `demo-tools` plugin: the `demo.write` operation has a real `ask` guard, so approving it in the inline approval card exercises `runs.approve` / `runs.reject` end to end. Point the agent at it in a script with the tool name `demo_write`.

## What it provides

### Entry points

| File                      | What                                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/dev.ts`              | Boots the runtime's `server` profile (threads, runs, usage, decisions, models, agent loop, the demo tool) on the session scope, then Vite with `@foldkit/vite-plugin`. Injects the transport URL and token as meta tags, prints one `READY` line. |
| `src/web/entry.ts`        | Browser entry: validates the UI module's Surfaces, installs the design-system stylesheet (light and dark), reads the meta tags and runs the Foldkit application with the transport client as its resource.                                        |
| `src/web/main.ts`         | The shell: sidebar (drawer on a phone), thread header, settings dialog; `Bundle.compose` places the view Bundles plus the Dialog and Tabs state Bundles, declares one Surface per view and exposes `uiModule` for validation.                     |
| `src/web/app.css`         | The app's token layer (neutrals, type, spacing, radius) over the shipped `--fk-*` theme, and the layout.                                                                                                                                          |
| `src/web/timeline.ts`     | Messages plus the running step's live events as timeline rows: user bubbles, assistant prose, one row per tool call with its result folded in.                                                                                                    |
| `src/web/markdown.ts`     | Paragraphs, headings, lists, quotes, code spans and fenced code, drawn as elements (no `innerHTML`); an unclosed fence stays code while it streams.                                                                                               |
| `src/server/profile.ts`   | The built-in plugin list for the dev app: the runtime's built-ins plus `models` (scripted provider when configured) and `agent-loop`.                                                                                                             |
| `src/server/scripted.ts`  | Loads the `MAOCODE_SCRIPTED_MODEL` JSON script into `ScriptedStep`s.                                                                                                                                                                              |
| `src/server/demo-tool.ts` | `demo.write` plus its `ask` guard.                                                                                                                                                                                                                |

### Views (one Bundle + one Surface each)

| Bundle       | Model / reads                                                                                   | Kernel operations                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ThreadList` | threads, the clock for row ages, error; the active id comes in as a view input                  | `threads.watch`, `threads.archive`                                                                                                                     |
| `ThreadView` | thread, messages, draft, the live step, tool statuses, open tool rows, run id, me and the agent | `messages.watch` (snapshot + deltas), `threads.create` (first message), `messages.send`, `agent.run`, `agent.events`, `agent.interrupt`, `agents.list` |
| `RunControl` | run id, state, reason, pending approval; the parked call comes in as a view input               | `runs.watch`, `runs.approve`, `runs.reject`                                                                                                            |
| `Plugins`    | load attempts, restore-files choice, last outcome, generation and changes                       | `plugins.history`, `plugins.revert`, `plugins.outcomes`, the transport generation stream                                                               |
| `Usage`      | usage groups per thread and per model; thread titles come in as a view input                    | `usage.report`, `agent.events` (`TurnFinished` reads it again)                                                                                         |

`Surface.read` is the only way the shell's view reads its own fields; `Module.validate(uiModule)` refuses a Surface that names an unknown Model path or Message, or one built against another application. Each view's Messages stay inside its Bundle: the shell routes them through the placement, and a child tells the shell what happened with an OutMessage (`SelectedThread`, `StartedThread`, `StartedRun`) instead of writing a sibling's Model. What one view draws from another's state reaches it as `viewInputs` the shell computes (the active thread, the parked call, thread titles), and the thread view is placed twice with `viewIn` (timeline, composer) so the shell can put the approval card between them.

## Design decisions

Ported from [`poc/web-hmr`](../../poc/web-hmr) (Bundle/Surface composition, Vite + Foldkit plugin, meta-tag injection, `optimizeDeps: { include: ['effect/http'] }`, the dev-process + Chromium test shape) and [`packages/transport`](../../packages/transport) (one socket per page, first-frame auth, typed errors, resume):

1. **One socket, operations only.** The shell holds the only connection as a `KernelClient` service (`@maocode/transport/client` `connect`); Bundles require it and call typed operations. The browser socket is `@effect/platform-browser`'s. Contract imports come from each plugin's `contracts` module, never from an implementation.
2. **Live messages are snapshot + delta, resumed.** `messages.watch` sends a `Snapshot`, then one `Delta` per message; the UI upserts both by message id, because a resumed watch snapshots only the messages after its cursor. The operation declares a kernel resume contract (`seq` in, `seq` out), so the transport resumes a dropped socket and a kernel reload restarts the watch after the last delivered seq: a reconnect asks for the gap instead of re-reading the whole thread, and still cannot duplicate a message (upsert by id).
3. **Live turn output is a preview, not state.** Text and tool calls arrive as `agent.events` into the in-progress assistant message (`#thread-streaming`); it gives way to the durable message from `messages.watch` as soon as a message stamped with the same `{ runId, step }` (`agent.step`) arrives, so the answer is never drawn twice. Interrupting calls `agent.interrupt` on the run id `agent.run` returned.
4. **Approval is the kernel's.** The card renders `runs.watch`'s `pendingApproval` and answers with `runs.approve` / `runs.reject`; the UI never invents a "needs approval" state. The demo tool's `ask` guard is what parks the run; `ApprovalNeeded` only names which tool row the card belongs to.
5. **Generation visibility.** The Plugins tab of Settings subscribes to `client.generations` and shows the generation and the plugin ids that changed, so a hot reload of a server plugin is visible without a reload. The shell keeps `client.status` as the dot beside Settings.
6. **Phone-first.** At 390 px the sidebar is a drawer (focus moves in on open and back to the menu button on close, Escape closes it), every control is a 44 px target, the composer sends on Enter and adds a line on Shift+Enter, focus-visible outlines, a `role=log` timeline and `role=alert` errors.
7. **Dev-only exposure.** The runtime's `@default` exposure list does not include `agent.*`, so the dev config adds `agent.run`, `agent.steer`, `agent.interrupt`, `agent.events` and `agents.list` next to `@default`. A hosted build would make the same choice in `server.expose` (or a policy plugin would narrow it).
8. **The dev home is disposable.** Every start rewrites `<home>/config.json` with a fresh token and port; plugin history and SQLite survive, so reverts and threads persist across restarts. `--token` exists for a stable token when a script needs one.

## Design

Quiet chrome, content first, after Claude, Codex, t3code and the dshfiles chat:

1. **Layout.** A sidebar (name, New thread, threads newest first with their age, archive on hover or always on touch, Settings and the connection dot at the bottom) and a main column: header (title, model chip, run state only while it says something), a 768 px timeline column pinned to its newest line, the composer under it. No thread selected: the composer alone, centred; a new thread is created by its first message, titled from it.
2. **Timeline.** User messages are right-aligned muted bubbles; assistant text is plain prose with Markdown. A tool call is one line (status dot, readable name, argument summary) that opens to its input and result. Seq numbers, step stamps, participant ids and generations stay out; a name shows only for a participant that is neither me nor the default agent.
3. **Approval** is a card under the tool row the run is parked on, with the call's arguments, the guard's reason, Reject and Approve.
4. **Composer.** Auto-growing textarea, one round button: Send (disabled while empty) or Stop while a turn runs.
5. **Settings** is a `foldkit-mixins-ui` Dialog with Tabs: Plugins (generation, restore choice, history and revert) and Usage (per thread by title, per model), read again after every turn instead of a refresh button.
6. **Tokens.** System font, 15 px on 1.6, an 8 px spacing scale, 6/8/12/18 px radii, warm neutral greys in `light-dark()` and the theme's accent, status tones and focus ring; light and dark follow `prefers-color-scheme`. Buttons, the dialog and tabs use the shipped recipes; `app.css` holds the rest.

## Tests

`pnpm exec vitest run apps/web`:

1. `test/ui-surface.test.ts` (unit): `Module.validate(uiModule)` is empty; a Surface built against another application is reported as `foreign-contract`; the shell Surface projects its own fields.
2. `test/thread-view.test.ts` (unit): a resumed `messages.watch` snapshot merges by id instead of replacing the thread's messages, and a delta upserts in seq order.
3. `test/timeline.test.ts` (unit): the streamed step gives way to its posted message (no duplicate), a tool result folds into its call row, names show only for other participants, the parked call is marked; Markdown blocks; the formatters.
4. `test/web.system.test.ts` (Playwright, real dev process): boots `src/dev.ts` with a scripted model and runs the same flow at 1280×800 and 390×844: the empty state, a first message that creates the thread and streams an answer with a code block (drawn once, without internal labels), a `demo.write` call parked on its inline approval card, Approve, `Saved.` and the run reaching `completed`, the tool row opened, and Settings → Usage naming the thread. Every wait is a DOM signal. With `MAOCODE_SCREENSHOTS=1` it writes `artifacts/{desktop,phone}-NN-*.png` (DevTools hidden, animations finished); a normal run leaves the committed ones untouched.

## Open

1. **No HMR proof here.** The PoC proved Model-preserving UI reloads and server plugin generation swaps; this app is built the same way (Foldkit Vite plugin, plugin host on the home's plugin directory) but its system test covers one boot, not an edit. Add an edit-and-observe test before claiming HMR in the product.
2. **The Plugins panel imports the plugin-host implementation** (`@maocode/plugin-host` exports contracts from its index), so Vite pulls its server-side module graph into the page (a dynamic-import warning, no failure). A `./contracts` export on the package would trim ~5 modules and the warning.
3. **Plugin history is empty by default**: the dev home has no plugin files. Drop a `*.plugin.ts` into `<home>/plugins/` to see entries, change a file to see a generation, and use the checkbox to choose whether a revert writes files back.
4. **No pagination for long threads**: `messages.watch` sends every message after the cursor, so a long thread loads whole. Page with `messages.list` when that matters. Reasoning parts are not drawn yet.
5. **No presence, attachments, steering, rename or model picker in the UI yet.** `presence.get`, `agent.steer` and `agents.list` are exposed and typed; only the first milestone views are drawn.
6. **The token is in a meta tag**, readable by any script on the page. That is fine for a loopback dev server; a hosted deployment needs a real session exchange.
7. **`demo.write` is a demo tool**, not a product tool: it appends to an in-memory journal. Real writes go through `plugins/tools-core`.
