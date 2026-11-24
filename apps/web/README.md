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

The dev app also loads a `demo-tools` plugin: the `demo.write` operation has a real `ask` guard, so approving it in the run-control card exercises `runs.approve` / `runs.reject` end to end. Point the agent at it in a script with the tool name `demo_write`.

## What it provides

### Entry points

| File                      | What                                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/dev.ts`              | Boots the runtime's `server` profile (threads, runs, usage, decisions, models, agent loop, the demo tool) on the session scope, then Vite with `@foldkit/vite-plugin`. Injects the transport URL and token as meta tags, prints one `READY` line. |
| `src/web/entry.ts`        | Browser entry: validates the UI module's Surfaces, installs the design-system stylesheet, reads the meta tags and runs the Foldkit application with the transport client as its resource.                                                         |
| `src/web/main.ts`         | The shell: `Bundle.compose` places the five view Bundles, declares one Surface per view and exposes `uiModule` for validation.                                                                                                                    |
| `src/server/profile.ts`   | The built-in plugin list for the dev app: the runtime's built-ins plus `models` (scripted provider when configured) and `agent-loop`.                                                                                                             |
| `src/server/scripted.ts`  | Loads the `MAOCODE_SCRIPTED_MODEL` JSON script into `ScriptedStep`s.                                                                                                                                                                              |
| `src/server/demo-tool.ts` | `demo.write` plus its `ask` guard.                                                                                                                                                                                                                |

### Views (one Bundle + one Surface each)

| Bundle       | Model / reads                                                             | Kernel operations                                                                                     |
| ------------ | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `ThreadList` | threads, draft, error                                                     | `threads.watch`, `threads.create`, `threads.archive`                                                  |
| `ThreadView` | thread id and title, messages, draft, streamed text, run id               | `messages.watch` (snapshot + deltas), `messages.send`, `agent.run`, `agent.events`, `agent.interrupt` |
| `RunControl` | run id, state, reason, pending approval                                   | `runs.watch`, `runs.approve`, `runs.reject`                                                           |
| `Plugins`    | load attempts, restore-files choice, last outcome, generation and changes | `plugins.history`, `plugins.revert`, `plugins.outcomes`, the transport generation stream              |
| `Usage`      | usage groups per thread and per model                                     | `usage.report`, `agent.events` (`TurnFinished` refreshes it)                                          |

`Surface.read` is the only way the shell's view reads its own fields; `Module.validate(uiModule)` refuses a Surface that names an unknown Model path or Message, or one built against another application. Each view's Messages stay inside its Bundle: the shell routes them through the placement, and a child tells the shell what happened with an OutMessage (`SelectedThread`, `StartedRun`) instead of writing a sibling's Model.

## Design decisions

Ported from [`poc/web-hmr`](../../poc/web-hmr) (Bundle/Surface composition, Vite + Foldkit plugin, meta-tag injection, `optimizeDeps: { include: ['effect/http'] }`, the dev-process + Chromium test shape) and [`packages/transport`](../../packages/transport) (one socket per page, first-frame auth, typed errors, resume):

1. **One socket, operations only.** The shell holds the only connection as a `KernelClient` service (`@maocode/transport/client` `connect`); Bundles require it and call typed operations. The browser socket is `@effect/platform-browser`'s. Contract imports come from each plugin's `contracts` module, never from an implementation.
2. **Live messages are snapshot + delta, resumed.** `messages.watch` sends a `Snapshot`, then one `Delta` per message; the UI upserts both by message id, because a resumed watch snapshots only the messages after its cursor. The operation declares a kernel resume contract (`seq` in, `seq` out), so the transport resumes a dropped socket and a kernel reload restarts the watch after the last delivered seq: a reconnect asks for the gap instead of re-reading the whole thread, and still cannot duplicate a message (upsert by id).
3. **Live turn output is a preview, not state.** Text arrives as `agent.events` deltas into `#thread-streaming`; the durable assistant message arrives through `messages.watch`. Interrupting calls `agent.interrupt` on the run id `agent.run` returned.
4. **Approval is the kernel's.** The card renders `runs.watch`'s `pendingApproval` and answers with `runs.approve` / `runs.reject`; the UI never invents a "needs approval" state. The demo tool's `ask` guard is what parks the run.
5. **Generation visibility.** The shell subscribes to `client.status` and `client.generations`; the Plugins panel shows the generation and the plugin ids that changed, so a hot reload of a server plugin is visible without a reload.
6. **Phone-first.** 390 px layout, 44 px controls, native form controls and labels, focus-visible outlines, `aria-live` for the stream and `role=alert` for errors.
7. **Dev-only exposure.** The runtime's `@default` exposure list does not include `agent.*`, so the dev config adds `agent.run`, `agent.steer`, `agent.interrupt`, `agent.events` and `agents.list` next to `@default`. A hosted build would make the same choice in `server.expose` (or a policy plugin would narrow it).
8. **The dev home is disposable.** Every start rewrites `<home>/config.json` with a fresh token and port; plugin history and SQLite survive, so reverts and threads persist across restarts. `--token` exists for a stable token when a script needs one.

## Tests

`pnpm exec vitest run apps/web`:

1. `test/ui-surface.test.ts` (unit): `Module.validate(uiModule)` is empty; a Surface built against another application is reported as `foreign-contract`; the shell Surface projects its own fields.
2. `test/thread-view.test.ts` (unit): a resumed `messages.watch` snapshot merges by id instead of replacing the thread's messages, and a delta upserts in seq order.
3. `test/web.system.test.ts` (Playwright, real dev process): boots `src/dev.ts` in a child process with a three-turn scripted script and Chromium at 390 px, creates a thread, sees the first answer streamed (`agent.events`) and then posted (`messages.watch`), sends a message whose scripted tool call is `demo.write`, sees the approval card, approves it, and sees the turn continue with `Saved.` and the run reach `completed`. Every wait is a DOM signal; screenshots land in `artifacts/` only with `MAOCODE_SCREENSHOTS=1`, so a normal run leaves the committed ones untouched.

## Open

1. **No HMR proof here.** The PoC proved Model-preserving UI reloads and server plugin generation swaps; this app is built the same way (Foldkit Vite plugin, plugin host on the home's plugin directory) but its system test covers one boot, not an edit. Add an edit-and-observe test before claiming HMR in the product.
2. **The Plugins panel imports the plugin-host implementation** (`@maocode/plugin-host` exports contracts from its index), so Vite pulls its server-side module graph into the page (a dynamic-import warning, no failure). A `./contracts` export on the package would trim ~5 modules and the warning.
3. **Plugin history is empty by default**: the dev home has no plugin files. Drop a `*.plugin.ts` into `<home>/plugins/` to see entries, change a file to see a generation, and use the checkbox to choose whether a revert writes files back.
4. **No thread title header on the thread view beyond the selected title**, no pagination for long threads: `messages.watch` sends every message after the cursor, so a long thread loads whole. Page with `messages.list` when that matters.
5. **No presence, attachments, steering or model picker in the UI yet.** `presence.get`, `agent.steer` and `agents.list` are exposed and typed; only the first milestone views are drawn.
6. **The token is in a meta tag**, readable by any script on the page. That is fine for a loopback dev server; a hosted deployment needs a real session exchange.
7. **`demo.write` is a demo tool**, not a product tool: it appends to an in-memory journal. Real writes go through `plugins/tools-core`.
