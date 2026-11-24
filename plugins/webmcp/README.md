# @maocode/webmcp

Agents control the maocode web UI through [WebMCP](https://webmachinelearning.github.io/webmcp/): the page registers one tool per exposed operation and per page action on `document.modelContext`, so an agent in or next to the browser (Chrome's, an extension, a DevTools script, our browser tests) drives the real app instead of CSS selectors. Built-in, on by default; a browser without WebMCP pays one feature check.

## WebMCP today (checked 2026-11-25)

1. **Spec**: W3C Web Machine Learning CG draft of 2026-11-24 ([spec](https://webmachinelearning.github.io/webmcp/), [repo](https://github.com/webmachinelearning/webmcp)). The getter is `document.modelContext` (moved from `navigator` in the 2026-05-27 draft); `registerTool(tool, { signal, exposedTo })` returns a Promise and unregisters when `signal` aborts (`unregisterTool` and the bulk `provideContext` / `clearContext` were removed in the 2026-03 revision); `getTools()` and `executeTool(tool, input)` let a page (or a test) call tools; `toolchange` / `toolactivated` / `toolcancel` events; annotations `readOnlyHint`, `untrustedContentHint`, `consequentialHint`; tool names are 1–128 of `[A-Za-z0-9_.-]`; secure contexts only (loopback counts); gated by the `tools` Permissions Policy (`'self'` by default).
2. **Chrome**: origin trial from Chrome 149, extended through Chrome 162 ([Chrome blog](https://developer.chrome.com/blog/ai-webmcp-origin-trial), [status summary](https://richdevtools.com/articles/web/webmcp-origin-trial)); Chrome 149 had only `navigator.modelContext`, 150+ `document.modelContext`. Local testing: `chrome://flags/#enable-webmcp-testing`. Edge: origin trial from 150. Firefox, Safari: not implemented.
3. **Measured here**: Playwright's bundled Chromium 159.0.8154.6 has the API with `--enable-blink-features=WebMCP` (or `--enable-experimental-web-platform-features`); `--enable-features=WebMCPTesting` does not turn it on. `registerTool` → `getTools` → `executeTool` round-trips and `toolchange` fires on the registering document.
4. **Polyfill**: [`@mcp-b/global`](https://docs.mcp-b.ai/packages/global) 6.2.0 (MIT) installs `document.modelContext` (current draft shape) and serves the tools to the MCP-B extension and other MCP-B transports.

## How it works

| Piece                                                                                                                                 | Where                                                              | Loaded                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `webmcp.page { origin }` (query, exposed, `mao webmcp page <origin>`): may this origin register tools, and which                      | `src/plugin.ts`, built-in `packages/runtime/src/webmcp-builtin.ts` | server, when the plugin is on                                                                       |
| Feature check: plugin `webmcp` enabled **and** (`'modelContext' in document` or `navigator`, or this browser opted into the polyfill) | `apps/web/src/web/main.ts` (`pageAgent` subscription)              | entry chunk                                                                                         |
| Shell glue: asks `webmcp.page`, lists `tools.list` on every generation, registers, turns page actions into the shell's Messages       | `apps/web/src/web/page-agent.ts`, `page-actions.ts`                | lazy chunk, only after the feature check passes                                                     |
| Bridge: descriptors → WebMCP tools, the registered set kept in step                                                                   | `src/bridge.ts` (`@maocode/webmcp/bridge`)                         | same lazy chunk                                                                                     |
| Polyfill                                                                                                                              | `src/polyfill.ts` (`@maocode/webmcp/polyfill`)                     | its own lazy chunk, only with `localStorage['maocode.webmcp.polyfill'] = 'mcp-b'` and no native API |
| Driver for tests and dev scripts: `pageTools(page).ready / names / call` over `getTools` + `executeTool`                              | `src/driver.ts` (`@maocode/webmcp/driver`)                         | Node side                                                                                           |

**Single declaration, no tool list.** Kernel tools are what `tools.list` returns for the page's participant (the same descriptors the palette, `mao` and the MCP server use: id, title, description, input JSON Schema, `readOnly`, `destructive`). Page tools are UI-only actions declared once as data next to the Messages they send (`PageAction`: name, title, description, Schema input, `messages(input)`):

1. `@maocode/docklayout/actions` (`layoutActions`): `layout.open`, `layout.close`, `layout.activate`, `layout.focusGroup`, `layout.command` (every `keyBindings` command: split, move, maximize, float, docks…; a new binding is a new action), `layout.group` (the group menu), `layout.preset.apply`, `layout.reset` (destructive: `confirm: true`).
2. The shell (`apps/web/src/web/page-actions.ts`): `thread.new`, `thread.open`, `settings.open`, `settings.tab`, `theme.choose`, `picker.open`, `palette.open`, `palette.tool`, `overlays.dismiss`, `menu.toggle`, plus the layout's lifted into `GotPanelsMessage`.
3. `page.state` (read-only): connection, the layout (groups, tabs, kinds, params, focus, maximized, floating), registered panel kinds, the thread the chrome acts on, open overlays, the palette query. Every page action answers with it, once the Model has settled (changed, then still for two 16 ms ticks; half a second when nothing changed).

A control drawn without a `PageAction` is a gap to close next to the control, not a special case in the bridge.

**Safety.** Kernel tools call `invokeById` on the page's own connection: the server decodes the input, checks exposure, runs `admit` guards, approvals and members checks exactly as for a click; the correlation id is `webmcp:<tool>:<n>`, so traces, the decisions log and message records show the channel. A destructive operation's input still needs its confirmation field (the server's Schema has no default for it) and its description says so; `consequentialHint` is set on every non-read-only tool and `untrustedContentHint` on every kernel tool (outputs can carry text other participants and models wrote). Page actions only send Messages a user's click would. Origins are opt-in: `webmcp.origins` defaults to loopback (`http://localhost:*`, `http://127.0.0.1:*`, `http://[::1]:*`, `https://localhost:*`); a LAN or hosted origin must be added. `webmcp.operations: false` or `webmcp.pageActions: false` withholds either set; `plugins disable webmcp` removes the feature check too (the page never loads the chunk).

## Cost

Measured with `node apps/web/src/bundle-size.ts` on an M-series Mac, 2026-11-25, same tree with the `pageAgent` hook removed vs present ([apps/web/README.md](../../apps/web/README.md#bundle-budgets), budget entry 66 000 / initial 320 000 B gz):

| Chunk                                          | Without      | With             | Delta                      |
| ---------------------------------------------- | ------------ | ---------------- | -------------------------- |
| Entry                                          | 63 566 B gz  | 63 825 B gz      | **+259 B gz** (+883 B raw) |
| Initial (entry + static imports)               | 339 230 B gz | 339 511 B gz     | +281 B gz                  |
| `page-agent` (glue, page actions, bridge)      | —            | 5 480 B gz, lazy | only with WebMCP           |
| MCP-B polyfill (`@mcp-b/global`, MCP SDK, zod) | —            | ~90 kB gz, lazy  | only with the opt-in       |

`apps/web/src/vite-config.ts` keeps `@mcp-b/*`, `@modelcontextprotocol/*` and `zod` out of the `vendor` group: without that the polyfill landed in the initial chunk (+86 kB gz); `apps/web/test/bundle-budget.test.ts` fails then (checked red, then green).

## Tests

1. `test/webmcp.test.ts` (unit): origin patterns (exact, `:*`, scheme, longer host, LAN, opaque), `webmcp.page` through a real kernel with default and configured origins, the config refusing a non-origin, operation tools (name, annotations, destructive description, `webmcp:` correlation id, failure text), page actions (decode before Messages, a refused input dispatches nothing, JSON Schema), the layout's declared actions.
2. `apps/web/test/webmcp.system.test.ts` (Playwright, real dev process, Chromium with native WebMCP, desktop and phone): `getTools` lists page actions and exposed operations and not an unexposed one; `page.layout.open`, `page.layout.command splitRight`, `page.palette.open`, `page.overlays.dismiss` change the real DOM; `page.layout.reset` without `confirm` is refused; `threads.create` + `messages.send` run through the kernel with a `webmcp:messages.send:<n>` correlation id; an invalid input is refused by the server; `page.thread.open` shows the agent's message. Fails without the bridge: no tool is ever registered, `ready` never settles. `MAOCODE_SCREENSHOTS=1` writes `apps/web/artifacts/webmcp-{desktop,phone}-0N-*.png`.
3. `apps/web/test/workbench.system.test.ts` opens its plugin panels through `page.layout.open` (the tool path, into the group holding the thread) instead of clicking the group menu. On 2026-11-25 16:09 the whole test is red on the shared tree for reasons outside this plugin (the unmodified version times out clicking the group menu's kind; the converted one gets past it and times out in the drag step on the new dock layout); the shell owner has the details.
4. `apps/web/test/bundle-budget.test.ts`: neither the bridge nor the polyfill is in the initial chunks.
5. Falsified: with the shell hook's plugin check pointed at another id, the system test times out waiting for its tools (`ready` never settles), 2026-11-25 16:02.

## Open

1. **No agent reaches it by default yet**: Chrome's built-in agent needs the origin trial token or the flag; the MCP-B extension needs the polyfill opt-in. A `mao` command that drives an open page (CDP → `executeTool`) would let a CLI agent use the same tools.
2. **Page actions do not wait for kernel work they start** (Settings reading its sections): the answer is the state once the Model settled, and `page.state` reads it again.
3. **Not every control is declared yet**: composer typing, attachments and the review card's buttons are reachable only through their kernel operations; each gets a `PageAction` next to it.
4. **The polyfill opt-in is per browser** (`localStorage`); a Settings switch would make it discoverable.
