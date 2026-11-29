# Agent browser plan

Versioned from `/Users/astahmer/dev/maocode-threads/thread-410c9f/.tmp/plans/agent-browser.md` (tracker G2). The scratch
plan holds the candidate table and the OpenCode Browse evidence; this file holds what we decided and what landed.

## Decision: Playwright sidecar first

**PREFERRED 2026-11-29:** the first adapter is Playwright behind a worker-side process seam. Playwright is already the
repository's real-browser dependency (tests and `verification/`), needs no second autonomous agent loop, and gives a
fresh context per launch, so one thread's session can be a process this installation started. This is an implementation
choice, not a measured speed claim: no benchmark compares the candidates yet.

| Candidate | Verdict | Why |
| --- | --- | --- |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) Apache-2.0 | adapt | The engine and the role/name modelling, behind our own typed seam. No MCP code copied. |
| [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) Apache-2.0 | defer | Strong debugging surface, Chromium-only; a second adapter, no measurements yet. |
| [agent-browser](https://github.com/vercel-labs/agent-browser) Apache-2.0 | defer | Compact refs are worth comparing; process and token cost unmeasured. |
| [OpenCode Browse](https://github.com/anomalyco/browse) MIT | adapt ideas | Ref and human-handoff patterns only. Its relay drives a signed-in profile, which is not the isolated default, and its extension link is unencrypted. |

Consequence: the adapter is a `BrowserDriver` seam (`plugins/agent-browser/src/driver.ts`). A second adapter implements it
and the operations do not change. Nothing here copies vendor code.

## Operations and authority

**MUST:** Schema operations, exposed once through the registry, so agents, MCP, CLI and the palette get them from one
declaration: `browser.navigate`, `browser.snapshot`, `browser.click`, `browser.fill`, `browser.screenshot`,
`browser.console`, `browser.network`, `browser.close`. Mutations say in their description that they run only when the user
asked. Refusals are `BrowserRefused { message, hint }` and every hint names a command or a setting, never a dead end.

**MUST:** off by default (`agent-browser.enabled`), because it spends a browser process and machine time and because the
isolation the plan owes is not proven. On, navigation off loopback passes an `admit` guard that asks a person
(`Verdict.ask`): leaving this machine is a decision, not a default.

**MUST:** a ref belongs to the snapshot that minted it (`g<generation>e<n>`), so a ref from an older snapshot matches no
element and is refused with "take a new snapshot". Snapshot, screenshot and console/network output are untrusted, bounded
(200 nodes, 100 console/network entries, 160 characters per name or line) and never logged.

## Lifecycle

**MUST:** one sidecar process per thread, started lazily by the first call that needs it. The supervisor owns the child,
its isolated profile and the stdin/stdout JSON framing; closing a thread closes the process and removes the profile. The
profile is always a directory this installation created (system temp by default); a `profileRoot` inside a browser people
sign in to is refused, and there is no fallback to the user's browser.

**MUST:** a browser context is not an OS sandbox. Egress, host filesystem access, portal grants and a real sandbox are
chunk 3 and stay unproven until tested; the plugin is off by default until they are.

## Chunks and files

1. **Landed (chunk 1)** — `plugins/agent-browser/{package.json,src/{contracts,protocol,driver,sidecar,supervisor,plugin,index}.ts}`
   and `test/sidecar.system.test.ts` with `test/fixture/index.html`; `packages/transport/test/no-node-imports.test.ts`
   (the child is listed with the other child scripts); `tooling/knip/caps.json` (the new workspace's baseline).
2. **Runtime builtin and live panel** — register the plugin as a runtime builtin (distribution list, loader, exposure) so
   the operations reach agents, MCP, CLI and the palette; then `plugins/agent-browser-web/` plus its island and one layout
   contribution: authenticated, bounded, view-only frames beside the thread, reconnect and backpressure, two independent
   panels, desktop and 390 px proof.
3. **Worker and portal integration** — capability selection, thread authority via the members guard, scoped portal
   grants for a thread's own dev server, redirect and subresource policy, OS sandbox and egress proof.

Thread teardown today is `browser.close` plus the plugin scope's `closeAll`. Observing `threads.archive` / `threads.purge`
to close a thread's browser is part of chunk 2, where the panel owns the visible lifecycle. Until the builtin is
registered, no channel serves these operations: the plugin is real and tested, and deliberately not loaded yet.

## Proof (chunk 1)

`pnpm exec vitest run plugins/agent-browser/test/sidecar.system.test.ts`: a real Vite fixture page on an ephemeral port,
the real sidecar child, navigate → snapshot refs → click → the page's own text changed, console and request metadata,
two threads with different pids and profiles, then `ps` finds no process and the profile directory is gone. Also: a
signed-in profile root is refused, and the plugin off by default refuses every operation with the setting to turn on.

## Open

1. **OPEN:** sandbox and egress per platform; whether a person may take control of the panel; retention of screenshots.
2. **DEFERRED:** real-browser pairing (a person's own profile) is a separate feature with its own consent, never a fallback.
3. **OPEN:** measure Playwright sidecar against agent-browser (startup, action latency, snapshot tokens) before claiming
   anything about speed.

Resume here: chunk 2 (the live panel); chunk 1 is green.
