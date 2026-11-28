# @maocode/webmcp

Agents control the maocode web UI through [WebMCP](https://webmachinelearning.github.io/webmcp/): a paired browser tab registers one tool per exposed operation and per page action on `document.modelContext`, and `page.tools` / `page.call` (the agent tool, the MCP tool, `mao page tools` / `mao page call`) reach the same tools the same way. Built-in, on by default; a browser without WebMCP pays one check.

## WebMCP today (checked 2026-11-25)

1. **Spec**: W3C Web Machine Learning CG draft of 2026-11-24 ([spec](https://webmachinelearning.github.io/webmcp/), [repo](https://github.com/webmachinelearning/webmcp)). The getter is `document.modelContext` (moved from `navigator` in the 2026-05-27 draft); `registerTool(tool, { signal, exposedTo })` returns a Promise and unregisters when `signal` aborts (`unregisterTool` and the bulk `provideContext` / `clearContext` were removed in the 2026-03 revision); `getTools()` and `executeTool(tool, input)` let a page call tools; `toolchange` / `toolactivated` / `toolcancel` events; annotations `readOnlyHint`, `untrustedContentHint`, `consequentialHint`; tool names are 1–128 of `[A-Za-z0-9_.-]`; secure contexts only (loopback counts); gated by the `tools` Permissions Policy (`'self'` by default).
2. **Chrome**: origin trial from Chrome 149, extended through Chrome 162 ([Chrome blog](https://developer.chrome.com/blog/ai-webmcp-origin-trial)). Local testing: `chrome://flags/#enable-webmcp-testing`. Edge: origin trial from 150. Firefox, Safari: not implemented.
3. **Measured here**: Playwright's bundled Chromium 159.0.8154.6 has the API with `--enable-blink-features=WebMCP`.
4. **Polyfill**: [`@mcp-b/global`](https://docs.mcp-b.ai/packages/global) 6.2.0 (MIT) installs `document.modelContext` (current draft shape).

## The authority model

1. **A tab pairs itself.** The page opens the reverse channel: `webmcp.tab { _tag: 'Open', origin }` on its own authenticated WebSocket, answered with a random pairing id (also a UUID, never derived from a title, a URL or a port) and an expiry five minutes out. Only that exact connection can poll, claim, finish or revoke it, and only a human participant without `onBehalfOf` may open one. `page.tools` / `page.call` name the pairing id; there is no CDP endpoint, no port and no substring tab selection anywhere in the input.
2. **Every call re-checks.** Before listing, before calling and after the tab answers, the channel asks the live transport session for the operation: still authenticated, still exposed, still inside the credential ceiling, and the same principal, scope, owner flag and grant the tab paired with. A caller whose ceiling differs is refused outright instead of silently narrowed; when both sessions carry a grant, the target operation must be in both — the caller × page intersection. Pairings die with their connection, on revocation, on expiry and on a kernel generation change.
3. **Decisions stay human.** `page.approval.*`, `page.review.*` and `page.composer.send` are not page tools at all (`webmcpLocal: false` in `shell-actions.ts`). Operations that decide a parked gate are refused by the channel: the kernel declares them (`approval: true`: `runs.approve`, `reviews.accept`, `agent.plan.approve`, hooks, compositions, federation, relay, pairing), and `consentDecisions` names the few that still do not (`runs.reject`, `reviews.reject`, `reviews.requestChanges`, `questions.answer`). A model-supplied `confirm: true` answers nothing: the person uses the in-page control.
4. **Reading is untrusted.** Tool output, titles, errors and page-supplied descriptions are data, never authority; results are capped (65 536 chars, 512 tools) and every non-read-only tool is `consequentialHint`.
5. **Page reads are opt-in and still reads.** `page.visibleErrors`, `page.accessibilitySnapshot` and `page.wait` exist only when `webmcp.reads` is set (default off: they show what other participants wrote on screen), answer only through `page.call` (`@admin`, the paired tab's own principal, scope and grant, re-checked per call), carry `untrusted: true`, and never copy a typed value, a password field, an `aria-hidden` subtree, a `data-webmcp-sensitive` subtree, a credential shape or a pairing id. Bounds: 400 nodes, 40 live regions, 40 levels of depth, a 160-character name and 500 characters per error line.

## How it works

| Piece                                                                                                                 | Where                                                              | Loaded                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `webmcp.page { origin }` (query, exposed, `mao webmcp page <origin>`): may this origin register tools, and which      | `src/plugin.ts`, built-in `packages/runtime/src/webmcp-builtin.ts` | server, when the plugin is on                                                     |
| Pairing, listing and calling: `webmcp.tab`, `page.tools`, `page.call`                                                 | `src/pages.ts`, `src/contracts.ts`                                 | server, when the plugin is on                                                     |
| Shell glue: opens the pairing, answers polls from the server, runs page actions, lists `tools.surface` per generation | `apps/web/src/web/page-agent.ts`, `page-actions.ts`                | lazy chunk, only after the user pairs the tab                                     |
| Shell actions, one list for the ⌘K palette and the page tools                                                         | `apps/web/src/web/shell-actions.ts`                                | lazy chunk the palette fetches right after boot                                   |
| Page reads: `page.visibleErrors`, `page.accessibilitySnapshot`, `page.wait`                                           | `src/reads.ts` (`@maocode/webmcp/reads`)                           | with the bridge, only when `webmcp.reads` is on                                   |
| Pairing strip and the Pair/Revoke control                                                                             | `apps/web/src/web/main.ts`                                         | entry chunk                                                                       |
| Settings › WebMCP: the MCP-B polyfill switch (`settings.sections`)                                                    | `ui/settings.js`, contributed by `src/plugin.ts`                   | with Settings, only while the plugin is on                                        |
| Bridge: descriptors → WebMCP tools, the registered set kept in step                                                   | `src/bridge.ts` (`@maocode/webmcp/bridge`)                         | same lazy chunk                                                                   |
| Polyfill                                                                                                              | `src/polyfill.ts` (`@maocode/webmcp/polyfill`)                     | its own lazy chunk, only with `localStorage['maocode.webmcp.polyfill'] = 'mcp-b'` |
| `mao page tools` / `mao page call` (`--remote`/`--remote-url`/`--server`, `--pairing`, `--input`)                     | `apps/cli/src/commands/page.ts`                                    | CLI                                                                               |

**Single declaration.** Kernel tools are what `tools.list` returns for the page's participant. Page tools are UI-only actions declared once as data next to the Messages they send (`PageAction`): `@maocode/docklayout/actions` (open, close, activate, focus, command, group, preset, reset — destructive ones need `confirm: true`) and the shell's `webmcpLocal` actions in `apps/web/src/web/shell-actions.ts` (`thread.new`, `thread.open`, `picker.open`, `settings.open`, `settings.tab`, `settings.profiles`, `composer.type`, `composer.removeAttachment`, `palette.open`, `overlays.dismiss`, `menu.toggle`, `shortcuts.open`, `zen.toggle`, `panel.open`). Approvals, reviews, the send, the file picker, the agent/model choice, interrupts and budget resumes stay human: the palette still lists them, the page tools do not. `page.state` (read-only) reports connection, thread, overlays, layout, kinds and the render revision — no drafts, tokens, params or message bodies; `page.visibleErrors`, `page.accessibilitySnapshot` and `page.wait` join them only under `webmcp.reads`.

**Page QA semantics.** Three reads report what the person sees, typed and bounded. `page.visibleErrors` lists the visible alerts and live regions (`error` for `alert`/`assertive`, `info` for `status`/`polite`), each redacted; `page.accessibilitySnapshot` is a DOM/ARIA approximation of the accessible tree — role, accessible name, depth, document order, the state flags a control declares, and the focused node — labelled `untrusted` and truncated with a `total`; `page.wait` takes the `revision` a previous answer reported and resolves when the page applied a later update, so a caller waits on an event instead of sleeping. `page.state` carries the revision too. Every page action answers the state after the shell applied it and the browser painted it, so `revision` advancing is the "rendered" signal, distinct from a server operation's own result.

**Tool budget.** The page does not register all ~260–300 exposed operations (`tools.surface`, channel `webmcp`, [plans/26](../../plans/26-tool-context.md)); past 40 tools or ~10k tokens it registers `tools.search`, `tools.describe`, `tools.call`, the core and the open panels' operations, and aborts the signal of each tool that left. `tools.call` is unwrapped by the channel: it authorizes the _target_ operation, so an indirect call cannot reach a decision, this channel's own control plane or another page action.

**Diagnostics.** `src/driver.ts` (`@maocode/webmcp/driver`) and `src/devtools.ts` (`@maocode/webmcp/devtools`) stay for tests and dev scripts: the driver talks to a page through `getTools` / `executeTool`, the DevTools adapter attaches over CDP. They are off by default — no operation, no CLI flag and no config setting reaches them — and they authorize nothing: every callback the diagnostic registry registers answers a refusal, because a native page callback is not an authenticated transport session. CDP attaches only to a browser the caller itself launched.

**Origins.** A page pairs when its origin is loopback, one this installation serves (`server.host:server.port`, a wildcard bind's LAN addresses, `federation.publicUrl`) or listed in `webmcp.origins` (which replaces the defaults). `webmcp.page` answers with the patterns in effect and why an origin is refused.

**Exposure.** `webmcp.tab`, `page.tools` and `page.call` are `@admin` (`packages/runtime/src/exposure.ts`): a default, `@ui` or guest credential cannot pair, read or drive a tab.

## Driving a paired tab from the CLI and agents

```sh
# In the tab you mean, click Pair WebMCP: the strip shows its pairing id.
mao page tools --remote --pairing <pairing-id>          # what that tab registered
mao page call page.state --remote --pairing <pairing-id>
mao page call page.layout.open --input '{"kind":"usage"}' --pairing <pairing-id> --server work
mao page call threads.create --input '{"title":"from mao page"}' --remote --pairing <pairing-id>
mao page call tools.call --input '{"operation":"runs.list"}' --remote --pairing <pairing-id>
```

1. **One implementation, every channel.** `page.tools` and `page.call` are operations, exposed with `exposeTools`: the same calls are the `mao page` verbs, the agent tools, the MCP tools and palette actions. The CLI needs an authenticated server (`--remote`, `--remote-url` or `--server`) and the exact pairing id; `--input` is one JSON object (`-` reads stdin), `{}` when omitted.
2. **A refusal is a failure.** A decision, a page action that refuses its input, an expired pairing, a different participant: `page.call` fails with the channel's own text and a hint, and the CLI exits non-zero.
3. **Revoke, expire, reconnect.** Revoke WebMCP in the strip, close the tab, change plugin generation or let the five minutes pass: the pairing is gone, and the next call says to pair again.

## What the reads do not prove

1. **Accessibility is an approximation.** Ordinary page JavaScript cannot read the browser's platform accessibility tree: the snapshot derives roles and names from the DOM and the ARIA the page declares, so computed names, shadow content, virtual nodes and platform mappings can differ. `apps/web/test/page-reads.system.test.ts` compares it with Chromium's own tree over CDP and tolerates the documented gap rather than claiming equality; a real accessibility tree still needs an authorized browser/DevTools adapter.
2. **Semantic state is not pixels.** A revision advancing says the shell applied the update and painted a frame; it says nothing about layout, contrast or whether a click would land there.
3. **Reads are off unless enabled.** `webmcp.reads` defaults to false, so a fresh installation registers no read at all.

## Tests

1. `test/webmcp.test.ts` (unit): origin patterns and the origins this installation serves; `webmcp.tab` pairing, exact-id lookup, revocation, expiry (TestClock) and generation change; the caller × page intersection (`credential ceiling`), a narrower caller, `tools.call` indirection refused for decisions and the control plane, synthetic approvals refused (`confirm: true` included), target substitution, and a different browser connection refused; the diagnostic registry refusing every call; operation tools and annotations; page actions; the layout's declared actions; the plugin's settings section.
2. `test/reads.test.ts` (unit): roles and names from ARIA, a `label[for]` and a placeholder, the focused node, redaction of credential shapes and pairing ids, the bounds and their `total`/`truncated` metadata, live-region levels, and hidden/password/sensitive subtrees staying out.
3. `apps/web/test/page-reads.system.test.ts` (Playwright, Chromium, desktop and phone): the reads are listed only with `webmcp.reads`, a draft never reaches the snapshot, the approximation is checked against Chromium's accessibility tree over CDP, the pairing strip is a visible status, another participant is refused, and `page.wait` answers `waited: false` on a quiet page and `waited: true` once a later update lands.
4. `apps/web/test/webmcp.system.test.ts` (Playwright, real dev process, Chromium with native WebMCP, desktop and phone): pairing from the strip, the listed tools, `page.layout.open`/`command`/`palette.open` changing the real DOM, `threads.create` + `messages.send` through the kernel with a `webmcp:` correlation id, a wrong pairing id and a second participant refused, revocation invalidating a tool found before the click.
5. `apps/web/test/page-actions.system.test.ts`: the paired agent types; a model-supplied `confirm` cannot send, approve or accept a review, and those controls still answer the person's click; the polyfill switch loads the bridge with the polyfill, the diagnostic registry cannot authenticate, and disabling the plugin removes the section and both lazy chunks. `MAOCODE_SCREENSHOTS=1` writes `apps/web/artifacts/page-actions-{desktop,phone}-0N-*.png`.
6. `apps/cli/test/page-cli.system.test.ts`: the dev server, a paired Chromium tab, then `mao page tools` / `mao page call` (list, layout action, refusal without `confirm`, revocation refused). Recorded, `MAOCODE_SCREENSHOTS=1`: [`apps/cli/artifacts/page-cli.txt`](../../apps/cli/artifacts/page-cli.txt).
7. `packages/runtime/test/exposure-groups.test.ts`: `webmcp.tab`, `page.tools` and `page.call` need `@admin`.
8. `apps/web/test/bundle-budget.test.ts`: neither the bridge nor the polyfill is in the initial chunks.

## Open

1. **An agent product is still not driven in a test**: Chrome's built-in agent needs the origin trial token or the flag, and the MCP-B extension needs the polyfill opt-in; what is proven is the protocol both use.
2. **Page actions do not wait for kernel work they start** (Settings reading its sections): the answer is the state once the shell applied the action and the browser painted it, and `revision` + `page.wait` catch the update that lands later.
3. **A waiting call holds the tab**: one page call runs at a time, so `page.wait` bounds itself (10 000 ms at most) and a concurrent call is refused rather than queued.
4. **The polyfill opt-in is per browser** (`localStorage`): turning it off takes effect at the next page load.
5. **Layout actions are not palette rows**: the layout has its own keys and group menu; `layout.*` stays WebMCP-only.
