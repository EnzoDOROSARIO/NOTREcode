# @maocode/webmcp

Agents control the maocode web UI through [WebMCP](https://webmachinelearning.github.io/webmcp/): the page registers one tool per exposed operation and per page action on `document.modelContext`, so an agent in or next to the browser (Chrome's, an extension, a DevTools script, our browser tests) drives the real app instead of CSS selectors. An agent _outside_ the browser reaches the same tools through `mao page tools` / `mao page call` (and the `page.tools` / `page.call` agent and MCP tools): the CLI attaches to a Chrome started with `--remote-debugging-port` over the DevTools protocol, or opens one with `--launch`. Built-in, on by default; a browser without WebMCP pays one feature check.

## WebMCP today (checked 2026-11-25)

1. **Spec**: W3C Web Machine Learning CG draft of 2026-11-24 ([spec](https://webmachinelearning.github.io/webmcp/), [repo](https://github.com/webmachinelearning/webmcp)). The getter is `document.modelContext` (moved from `navigator` in the 2026-05-27 draft); `registerTool(tool, { signal, exposedTo })` returns a Promise and unregisters when `signal` aborts (`unregisterTool` and the bulk `provideContext` / `clearContext` were removed in the 2026-03 revision); `getTools()` and `executeTool(tool, input)` let a page (or a test) call tools; `toolchange` / `toolactivated` / `toolcancel` events; annotations `readOnlyHint`, `untrustedContentHint`, `consequentialHint`; tool names are 1–128 of `[A-Za-z0-9_.-]`; secure contexts only (loopback counts); gated by the `tools` Permissions Policy (`'self'` by default).
2. **Chrome**: origin trial from Chrome 149, extended through Chrome 162 ([Chrome blog](https://developer.chrome.com/blog/ai-webmcp-origin-trial), [status summary](https://richdevtools.com/articles/web/webmcp-origin-trial)); Chrome 149 had only `navigator.modelContext`, 150+ `document.modelContext`. Local testing: `chrome://flags/#enable-webmcp-testing`. Edge: origin trial from 150. Firefox, Safari: not implemented.
3. **Measured here**: Playwright's bundled Chromium 159.0.8154.6 has the API with `--enable-blink-features=WebMCP` (or `--enable-experimental-web-platform-features`); `--enable-features=WebMCPTesting` does not turn it on. `registerTool` → `getTools` → `executeTool` round-trips and `toolchange` fires on the registering document.
4. **Polyfill**: [`@mcp-b/global`](https://docs.mcp-b.ai/packages/global) 6.2.0 (MIT) installs `document.modelContext` (current draft shape) and serves the tools to the MCP-B extension and other MCP-B transports.

## How it works

| Piece                                                                                                                                                 | Where                                                              | Loaded                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `webmcp.page { origin }` (query, exposed, `mao webmcp page <origin>`): may this origin register tools, and which                                      | `src/plugin.ts`, built-in `packages/runtime/src/webmcp-builtin.ts` | server, when the plugin is on                                                                       |
| Feature check: plugin `webmcp` enabled **and** (`'modelContext' in document` or `navigator`, or this browser opted into the polyfill)                 | `apps/web/src/web/main.ts` (`pageAgent` subscription)              | entry chunk                                                                                         |
| Shell glue: asks `webmcp.page`, lists `tools.list` on every generation, registers, turns page actions into the shell's Messages                       | `apps/web/src/web/page-agent.ts`, `page-actions.ts`                | lazy chunk, only after the feature check passes                                                     |
| Bridge: descriptors → WebMCP tools, the registered set kept in step                                                                                   | `src/bridge.ts` (`@maocode/webmcp/bridge`)                         | same lazy chunk                                                                                     |
| Polyfill                                                                                                                                              | `src/polyfill.ts` (`@maocode/webmcp/polyfill`)                     | its own lazy chunk, only with `localStorage['maocode.webmcp.polyfill'] = 'mcp-b'` and no native API |
| Driver for tests, dev scripts, the CLI and agents: `pageTools(page).list / names / ready / readyAny / settled / call` over `getTools` + `executeTool` | `src/driver.ts` (`@maocode/webmcp/driver`)                         | Node side                                                                                           |
| Page channel over the Chrome DevTools protocol: `/json/list` picks an open page, `Runtime.evaluate` runs the driver in it                             | `src/devtools.ts` (`@maocode/webmcp/devtools`)                     | Node side, imported by `page.tools` / `page.call` only                                              |
| `page.tools` and `page.call` (exposed): list or call the tools of an open page, from the CLI, an agent tool, an MCP client or the palette             | `src/pages.ts`, `src/contracts.ts`                                 | server, when the plugin is on                                                                       |
| `mao page tools` / `mao page call` (`--devtools`, `--launch`, `--page`, `--input`)                                                                    | `apps/cli/src/commands/page.ts`                                    | CLI                                                                                                 |

**Single declaration, no tool list.** Kernel tools are what `tools.list` returns for the page's participant (the same descriptors the palette, `mao` and the MCP server use: id, title, description, input JSON Schema, `readOnly`, `destructive`). Page tools are UI-only actions declared once as data next to the Messages they send (`PageAction`: name, title, description, Schema input, `messages(input)`):

1. `@maocode/docklayout/actions` (`layoutActions`): `layout.open`, `layout.close`, `layout.activate`, `layout.focusGroup`, `layout.command` (every `keyBindings` command: split, move, maximize, float, docks…; a new binding is a new action), `layout.group` (the group menu), `layout.preset.apply`, `layout.reset` (destructive: `confirm: true`).
2. The shell (`apps/web/src/web/page-actions.ts`): `thread.new`, `thread.open`, `settings.open`, `settings.tab`, `theme.choose`, `picker.open`, `palette.open`, `palette.tool`, `overlays.dismiss`, `menu.toggle`, plus the layout's lifted into `GotPanelsMessage`.
3. `page.state` (read-only): connection, the layout (groups, tabs, kinds, params, focus, maximized, floating), registered panel kinds, the thread the chrome acts on, open overlays, the palette query. Every page action answers with it, once the Model has settled (changed, then still for two 16 ms ticks; half a second when nothing changed).

A control drawn without a `PageAction` is a gap to close next to the control, not a special case in the bridge.

**Origins.** A page registers tools when its origin is one of:

1. the loopback origins (`http://localhost:*`, `http://127.0.0.1:*`, `http://[::1]:*`, `https://localhost:*`), so the dev app and a local build work with no setup;
2. an origin this installation itself serves: `server.host:server.port` (`mao serve`'s address), every LAN address a wildcard bind (`0.0.0.0`, `::`) is reachable at, and `federation.publicUrl` when set. Those pages are ours, served by us at an address we bound. `server.port: 0` picks a port at runtime, which this side cannot know, so that case adds nothing;
3. what `webmcp.origins` lists. The list _replaces_ the defaults (loopback and served origins too), so a hosted installation lists everything it wants.

`webmcp.page` answers with the patterns in effect (`origins`), so `mao webmcp page <origin>` says why an origin is refused and what to add. A foreign origin, another machine's LAN address or another port is never implied.

**Safety.** Kernel tools call `invokeById` on the page's own connection: the server decodes the input, checks exposure, runs `admit` guards, approvals and members checks exactly as for a click; the correlation id is `webmcp:<tool>:<n>`, so traces, the decisions log and message records show the channel. A destructive operation's input still needs its confirmation field (the server's Schema has no default for it) and its description says so; `consequentialHint` is set on every non-read-only tool and `untrustedContentHint` on every kernel tool (outputs can carry text other participants and models wrote). Page actions only send Messages a user's click would. `webmcp.operations: false` or `webmcp.pageActions: false` withholds either set; `plugins disable webmcp` removes the feature check too (the page never loads the chunk).

## Driving an open page from the CLI and agents

```sh
# A Chrome (or Playwright's Chromium) with DevTools open, on the app:
google-chrome --remote-debugging-port=9222 --enable-blink-features=WebMCP http://127.0.0.1:5173
mao page tools --devtools 9222                 # the tools the page registered, read/write, with their descriptions
mao page call page.state --devtools 9222       # the app as the user sees it
mao page call page.layout.open --input '{"kind":"usage"}' --devtools 9222
mao page call page.call --input '{"tool":"page.state"}' --devtools 9222   # an exposed operation, by its tool name

# Or let the CLI open its own browser at a URL (Playwright's Chromium, WebMCP on, closed after the call):
mao page tools --launch http://127.0.0.1:5173
```

1. **One implementation, every channel.** `page.tools` and `page.call` are operations, exposed with `exposeTools`: the same calls are the `mao page` verbs, the agent tools, the MCP tools and palette actions. `mao page` boots the core runtime and invokes the operation; `--input` is the tool input as one JSON object (`-` reads stdin), `{}` when omitted.
2. **Attach or launch.** `--devtools <url|port|ws://…>` (default `webmcp.devtools`, itself default `http://127.0.0.1:9222`) picks the browser: its `/json/list` names the open pages, `--page <url|title|id substring>` picks one when several are open, and the page's own `location`/`title` are read back for the answer. `--launch <url>` starts Playwright's Chromium with `--enable-blink-features=WebMCP` and `--remote-debugging-port=0`, waits for the `DevTools listening on` line on stderr, drives that browser, and closes it with the command. It needs Playwright installed next to the CLI (`pnpm add -D @playwright/test && pnpm exec playwright install chromium`); it is the dev/test path, not a CLI dependency.
3. **Wait on signals, not timers.** `page.tools` waits for the page's first `toolchange` when it registered nothing yet, then for a 150 ms quiet window so a listing is never a prefix of the registration burst; `page.call` waits for its named tool the same way (10 s, with the name in the failure). Both time out with a recovery hint instead of hanging.
4. **A refusal is a failure.** A page action that refuses its input (a destructive one without `confirm: true`, a name that decodes to nothing) or an exposed operation that fails makes `page.call` fail with the page's own text and a hint pointing at `mao page tools`; the CLI exits non-zero, so a script or an agent sees the refusal.
5. **It is the page's own connection.** Kernel operations reached this way run through the page's WebSocket with its participant, exposure, guards and approvals: the correlation id is `webmcp:<tool>:<n>` exactly as for an in-browser agent. Nothing new is authorized by attaching.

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

1. `test/webmcp.test.ts` (unit): origin patterns (exact, `:*`, scheme, longer host, LAN, opaque); the origins this installation serves (`server.host:server.port`, every LAN address of a wildcard bind from the host's interfaces, `federation.publicUrl`, `server.port: 0` adding nothing, an explicit list replacing them) and `webmcp.page` through a real kernel with a config fixture and a `Host` fixture; the config refusing a non-origin or a bad DevTools endpoint; the page channel's exposure (`page.tools` and `page.call` reach the one `exposeTools` declaration, `page.call` says it runs only when the user asked); `devtoolsBase` and `chooseTarget`; operation tools (name, annotations, destructive description, `webmcp:` correlation id, failure text); page actions (decode before Messages, a refused input dispatches nothing and reads as one line, JSON Schema); the layout's declared actions.
2. `apps/web/test/webmcp.system.test.ts` (Playwright, real dev process, Chromium with native WebMCP, desktop and phone): `getTools` lists page actions and exposed operations and not an unexposed one; `page.layout.open`, `page.layout.command splitRight`, `page.palette.open`, `page.overlays.dismiss` change the real DOM; `page.layout.reset` without `confirm` is refused; `threads.create` + `messages.send` run through the kernel with a `webmcp:messages.send:<n>` correlation id; an invalid input is refused by the server; `page.thread.open` shows the agent's message. Fails without the bridge: no tool is ever registered, `ready` never settles. `MAOCODE_SCREENSHOTS=1` writes `apps/web/artifacts/webmcp-{desktop,phone}-0N-*.png`.
3. `apps/web/test/workbench.system.test.ts` opens its plugin panels through `page.layout.open` (the tool path, into the group holding the thread) instead of clicking the group menu. On 2026-11-25 16:09 the whole test is red on the shared tree for reasons outside this plugin (the unmodified version times out clicking the group menu's kind; the converted one gets past it and times out in the drag step on the new dock layout); the shell owner has the details.
4. `apps/web/test/bundle-budget.test.ts`: neither the bridge nor the polyfill is in the initial chunks.
5. `apps/cli/test/page-cli.system.test.ts` (real processes): the dev server on ephemeral ports, Chromium with native WebMCP and `--remote-debugging-port`, then `mao page tools` (data, layout, palette and operation tools), `mao page call page.state` (connected), `mao page call page.layout.open {"kind":"settings"}` (the real shell update added the Settings panel), `mao page call threads.create` (an exposed operation runs through the page's own connection), `mao page call page.layout.reset` without `confirm` (refused, exit 1) and `mao page tools --launch <dev-url>` / `mao page call page.state --launch` (the browser the CLI opened is connected and registers the same tools). Recorded, `MAOCODE_SCREENSHOTS=1`: [`apps/cli/artifacts/page-cli.txt`](../../apps/cli/artifacts/page-cli.txt).
6. Falsified: with the shell hook's plugin check pointed at another id, the system test times out waiting for its tools (`ready` never settles), 2026-11-25 16:02; with the served origins removed from `webmcp.page`'s default patterns, both served-origin tests fail while loopback still passes, 2026-11-25 17:32.

## Open

1. **An agent product is still not driven in a test**: Chrome's built-in agent needs the origin trial token or the flag, and the MCP-B extension needs the polyfill opt-in; what is proven is the protocol both use (the browser tests call `getTools`/`executeTool` in the page, and `mao page` calls the same through CDP in Chromium).
2. **`--launch` needs Playwright next to the CLI**: it is a devDependency of the checkout, so an installed `mao` without Playwright refuses with the install hint; attaching to a Chrome the person started always works.
3. **Page actions do not wait for kernel work they start** (Settings reading its sections): the answer is the state once the Model settled, and `page.state` reads it again.
4. **Not every control is declared yet**: composer typing, attachments and the review card's buttons are reachable only through their kernel operations; each gets a `PageAction` next to it.
5. **The polyfill opt-in is per browser** (`localStorage`); a Settings switch would make it discoverable.
