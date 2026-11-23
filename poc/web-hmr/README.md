# PoC: Foldkit web UI as a plugin, with hot reload of UI and server plugins

Proves the frontend half of the HMR requirement ([poc/hmr](../hmr) proves the server half): a Foldkit UI talks to the kernel only through operations over one WebSocket, a UI edit keeps the Model, and a server plugin edit changes live data without touching the page or the socket.

## What it shows

The [test](test/web-hmr.test.ts) starts the real dev entry ([dev.ts](src/dev.ts), the same process `pnpm run dev` runs) and Playwright Chromium at 390 px concurrently ([dev-session.ts](test/dev-session.ts)), then makes one edit of each kind on disk. Every wait is on a signal (the dev process's `READY` line, text in the DOM), never on time:

1. **Server plugin edit.** [titles.plugin.ts](plugins/titles.plugin.ts) contributes a `finalize` to `threads.watch` that prefixes titles. Rewriting its prefix (`#` → `[v2]`) makes [poc/hmr's hot plugins](../hmr/src/hot-plugins.ts) (`hot.watch`) build a new kernel generation; `threads.watch` (`onGenerationChange: 'restart'`) restarts on it, and the page shows the new titles. Asserted: no page reload (a DOM marker survives), the browser opened **one** kernel WebSocket, the server accepted **one** connection (`GET /stats`), the page reports `connection c1 · generation N` with N ≥ 3.
2. **UI edit.** Rewriting the heading in [heading.ts](src/web/heading.ts) while the draft input holds unsent text. `@foldkit/vite-plugin` reloads the page and restores the Model: the draft `unsent draft` is still in the input after the edit, the DOM marker is gone (a full reload), and the threads come back from the server.
3. **Bundled contribution edit.** Rewriting the button label in [thread-list.ts](src/web/thread-list.ts) (the thread-list `foldkit-bundle` Bundle) with the same unsent draft: the draft, which now lives in the Bundle's slice of the shell Model (`model.threadList.draft`), survives the reload. The page logs no error or `pageerror` during the whole run.
4. **Falsified:** with `onGenerationChange: 'keep'` on `threads.watch`, the server-edit step times out (the old subscription keeps the old finalize).

Screenshots (written by the bench): [01-initial.png](artifacts/01-initial.png), [02-after-server-plugin-edit.png](artifacts/02-after-server-plugin-edit.png), [03-after-ui-edit.png](artifacts/03-after-ui-edit.png).

Test time, Apple M4 at load average ~15 (2026-11-23): 5.4 s before (three edits of each kind, screenshots, latency assertions, sequential boot) → 1.8–2.6 s after. The boot got cheaper too: Chromium launches while the dev process boots, Vite starts while the kernel loads its plugins (the page reads the kernel URL from a `Deferred` when it requests `index.html`), `server.warmup` transforms the entry graph before the first request, `@effect/platform-node` subpath imports skip the ~0.5 s barrel import, and `optimizeDeps.include: ['effect/http']` prebundles the one Effect entry `@foldkit/vite-plugin` does not force-include (page load: 482 → 272 module requests, and no second, raw copy of Effect in the page).

### Edit → visible latency

[bench/hmr-latency.ts](bench/hmr-latency.ts) (`node poc/web-hmr/bench/hmr-latency.ts --runs 3`) does 3 edits of each kind per run and writes the screenshots on the first run. After the test speed-up, 3 runs at load average ~15: server 66–79 ms (median 66–67), UI 145–299 ms (median 155–252), bundled 146–383 ms (median 146–180), boot to the first thread on the page 1.4–1.9 s.

Apple M4, 24 GB, Node 24.11.1, headless Chromium (Playwright 1.65.1). From `writeFile` to the expected text in the DOM (polled every animation frame), 3 edits per run, 5 runs:

| Edit                          | Samples (ms) | Median per run |
| ----------------------------- | ------------ | -------------- |
| Server plugin (`*.plugin.ts`) | 65–78        | **66–67 ms**   |
| UI module (Foldkit view)      | 143–274      | **151–254 ms** |

With Foldkit Plus (same machine, 6 runs, the bundled edit in 5 of them, 2026-11-23; one baseline run just before the change: server 66–70 ms, median 66; UI 147–249 ms, median 238):

| Edit                                    | Samples (ms) | Median per run |
| --------------------------------------- | ------------ | -------------- |
| Server plugin (`*.plugin.ts`)           | 66–77        | **66–67 ms**   |
| UI module (`heading.ts`)                | 146–316      | **221–260 ms** |
| Bundled contribution (`thread-list.ts`) | 143–237      | **145–149 ms** |

Unchanged within noise: the UI path stays a full reload, and the first edit of a run is the slow one.

The server path includes poc/hmr's 30 ms watcher debounce; the reload itself takes ~6 ms. After the move to Effect platform services one run measured server 66–71 ms (median 66 ms) and UI 148–199 ms (median 150 ms): unchanged. The UI path is a full page reload: Vite module fetch, Foldkit boot, Model restore, new kernel WebSocket and the first `threads.watch` element.

## How it fits together

1. [contracts.ts](src/contracts.ts): `threads.create` (mutation) and `threads.watch` (subscription), Effect Schema contracts shared by server, plugins and browser. Plugins import them as `@maocode/poc-web-hmr/contracts` (package self-reference), so a plugin file works from any directory.
2. [threads-plugin.ts](src/threads-plugin.ts): the stable base plugin. Its store is created outside `setup`, which reruns on every generation.
3. [kernel-server.ts](src/kernel-server.ts): the generic operation-over-WebSocket bridge from poc/multiplayer (`kernel.invokeEncoded` / `streamEncoded`; failures are the kernel's `WireError`, checked by [kernel-server.test.ts](test/kernel-server.test.ts)), plus `Welcome` and `Generation` frames so the page can show which connection and generation it sees.
4. [kernel-client.ts](src/web/kernel-client.ts): a `KernelClient` service (`invoke`, `stream`, typed by `OperationDef`) provided to the Foldkit runtime as `resources`. One socket per page, multiplexed by request id.
5. [thread-list.ts](src/web/thread-list.ts): the thread list as a UI contribution, one `foldkit-bundle` Bundle (Model, Message, `CreateThread` Command over `threads.create`, `threads.watch` Subscription, view). The view draws the draft with `Input`, **New thread** with `Button` and the list with `Item.group` from `foldkit-mixins-ui`, each styled by its shipped recipe (`Recipes.X.style({})`). No business logic in the UI.
6. [main.ts](src/web/main.ts): the shell. `Bundle.compose` places the Bundle under `threadList` next to the shell's own `connectionId`/`generation`; `placements.runtime` builds the Foldkit config (child update, Subscriptions and the `KernelClient` requirement lifted). Two `foldkit-surface` Surfaces declare what each part reads and sends (`ThreadList`: `threadList`, `GotThreadListMessage`; `Status`: `connectionId`, `generation`, nothing sent); [entry.ts](src/web/entry.ts) refuses to start when `Module.validate` reports a finding and installs the theme tokens (`AppStyle.make(...).stylesheet`). [ui-surface.test.ts](test/ui-surface.test.ts) checks `[]` for the real module and a `foreign-contract` finding for a Surface built against another application.

## Platform

No `node:*` imports except one: `createServer` from `node:http`, passed to `NodeHttpServer.make` in [kernel-server.ts](src/kernel-server.ts) (no factory-free variant exists in `@effect/platform-node` 4.1.5).

1. Server: `effect/http` on `NodeHttpServer.make`; the kernel socket is `HttpServerRequest.upgrade`, read with `Socket.readerString`. `GET /stats` is an `HttpServerResponse.jsonUnsafe`. `websocket: { clientTracking: false }` avoids a shutdown deadlock in `NodeHttpServer` (see poc/multiplayer's README).
2. Browser: [kernel-client.ts](src/web/kernel-client.ts) uses `Socket.makeWebSocket`; [entry.ts](src/web/entry.ts) provides `BrowserSocket.layerWebSocketConstructor`.
3. [dev.ts](src/dev.ts): flags through `effect/cli` (`Command`, `Flag`), paths through `Path`, run with `NodeRuntime.runMain` and `NodeServices.layer` + `Digest.layerWebCrypto` (poc/hmr's history hashes plugin versions). Vite stays a Promise API behind `Effect.acquireRelease`. New flag `--history` (default `.runtime/history`).
4. Test and bench share [dev-session.ts](test/dev-session.ts): `ChildProcess.make` for the dev process (killed when the scope closes), `FileSystem` for the edits, `HttpClient` + `FetchHttpClient.layer` for `/stats`, all from `Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)`. Playwright stays a Promise API.
5. The package no longer depends on `ws` directly.

## Run

```sh
pnpm exec playwright install chromium   # once
pnpm exec vitest run poc/web-hmr        # the proof
node poc/web-hmr/bench/hmr-latency.ts --runs 3   # latency numbers and screenshots
pnpm --filter @maocode/poc-web-hmr run dev   # by hand: http://127.0.0.1:5173, edit plugins/*.plugin.ts or src/web/*
```

The test and the bench clear `.runtime/` (gitignored), copy `plugins/titles.plugin.ts` into `.runtime/plugins/`, keep plugin history in `.runtime/history/`, and restore `src/web/heading.ts` and `src/web/thread-list.ts` when they finish (also on a timeout: the scope is interrupted). Run one at a time: both edit the same source files.

## What `@foldkit/vite-plugin` preserves, and what it does not

It is **not** module-level HMR. On any change to a module in the browser graph, `handleHotUpdate` sends `full-reload`; the runtime flushes the encoded Model to the Vite server on `vite:beforeFullReload`, and the next boot asks for it back and skips `init`. Consequences, all observed or read in `foldkit@0.171.0` / `@foldkit/vite-plugin@0.29.1`:

1. **The Model survives; nothing else does.** Resources (our kernel socket), Subscriptions and in-flight Commands restart. Every UI edit opens a new kernel connection (the bench's `kernelReconnectsCausedByUiEdits` is 6 for 6 UI edits; 7 in one run, where one edit caused two reloads). Server state is fine because `threads.watch` re-emits the snapshot.
2. **A Model schema change drops the state silently.** If the preserved Model no longer decodes against the edited `Model` Schema, the runtime falls back to `init` (`runtime.js`, `onFailure: () => runInit`).
3. **The container needs an `id`** for preservation; a manual refresh clears it.
4. Files outside the browser module graph (the server plugins) never trigger a page reload, so the two reload paths stay independent.

## Limitations

1. Server plugin limits are poc/hmr's: Node never unloads the old modules; all plugin files reload together.
2. A Model restore replays no in-flight `threads.create`: a click whose reply was in flight during a UI reload creates the thread, but the page only sees it through `threads.watch`.
3. `threads.watch` restarts on every generation, even when its compiled plan did not change; every subscriber gets a full snapshot on each reload.
4. No authentication, loopback only; the kernel URL reaches the page through an injected `<meta>` tag (a Vite `ws` proxy logged `ECONNRESET` on every reload and added a hop).
5. UI contributions are composed at build time: the shell imports the thread-list Bundle. Loading a UI plugin's Bundle at runtime (without a page reload) is not shown; `Bundle.compose` builds the Model Schema once, and Foldkit 0.171's `EmbedHandle.disposeAsync` is the likely seam for that.

## Foldkit Plus: adopted on Foldkit 0.171

Installed and used here: `foldkit-bundle` 0.14.0, `foldkit-surface` 0.17.0, `foldkit-mixins` 0.28.0, `foldkit-mixins-ui` 0.29.0 (with its peers `foldkit-primitives` 0.23.0, `foldkit-media` 0.11.0, `@foldkit/ui` 0.171.0). All community-maintained (`doeixd/foldkit-plus`, "not affiliated with the Foldkit maintainers"), 0.x, MIT, first released 2026-11-19.

### Compatibility with `foldkit` 0.171.0

Every package peers `foldkit: ^0.170.0` (`foldkit-mixins-ui` also `@foldkit/ui: ^0.170.0`), which excludes 0.171. The root `pnpm-workspace.yaml` allows it with `peerDependencyRules.allowedVersions` (`foldkit`, `@foldkit/ui`: `0.171.0`); pnpm installs a single `foldkit@0.171.0` copy. No downgrade was needed:

1. `pnpm run typecheck` passes on the code above, which calls `Bundle.make`, `Bundle.compose`/`withMessages`/`withChild`, `placements.runtime`/`update`, `children.threadList.view`, `Surface.application`/`surface`/`read`, `Module.make`/`validate`/`add`, `Input.view`, `Button.view`, `Item.group`, `Recipes.{Input,Button,Item,ItemGroup}.style`, `Style.install` and `AppStyle.make`.
2. The same sources with `skipLibCheck: false` load 481 Foldkit Plus declaration files against Foldkit 0.171's and report 0 errors (a deliberate type error in a probe file is reported, so the run checks).
3. The 0.171 breaking changes do not reach the installed code: no Foldkit Plus file uses keyed lazy views, and none of its 64 `Command.define`/`Mount.define` call sites passes an empty `messages` list.
4. In Chromium, the Playwright run above renders the Bundle, routes its Messages, runs its Command and Subscription through the `KernelClient` resource, and reports no console error or `pageerror`.

### Production bundle

`vite build` of [index.html](index.html), Vite 8.3.8, minified JS:

| Build                              | JS        | gzip             |
| ---------------------------------- | --------- | ---------------- |
| Before (hand-written view)         | 322.51 kB | 106.49 kB        |
| After (Bundle, Surface, 3 widgets) | 478.13 kB | 157.66 kB        |
| Delta                              | +155.6 kB | +51.2 kB (+48 %) |

By source map: `foldkit-mixins` 87.2 kB (resolver, theme tokens, stylesheet builder), `foldkit-mixins-ui` 21.6 kB, `foldkit-bundle` 16.0 kB, `foldkit-surface` 12.9 kB, `foldkit-metadata` 0.8 kB, `@foldkit/ui` 1.1 kB; the rest is Effect and Foldkit modules the new code pulls in. Bundle plus Surface cost ~29 kB raw; the design system is most of the delta, and it is mostly a fixed cost (theme and resolver), not per widget.

### Verdict

Worth adopting for UI contributions and the design-system baseline, with exact pins and this PoC as the compatibility check on every bump.

1. **DX.** One `Bundle.make` value replaces five hand-wired Submodel lifts (update fold, init, Subscriptions, resources, view); the shell's own update is typed without the child's wrapper (`Match.valueTags` over `ReceivedConnection` only). It worked on the first browser run. The cost is reading: ~7,500 README lines across the four packages, and dense generic types in errors.
2. **Type safety.** The `KernelClient` requirement of the Bundle's Command and Subscription reaches `resources` without annotations; Surfaces cannot name a field or a Message the Model lacks (compile error), and `Module.validate` adds the cross-application check at startup. Gap: `Bundle.compose` types a child's Model as a Codec, so a Surface stops at the placement field (`threadList`) and cannot declare which of the child's fields it reads.
3. **Enforcement is declarative only.** A Surface does not stop a view from reading the Model directly; `Module.validate` finds unknown paths, unknown Messages, duplicates and foreign contracts, not undeclared reads. A UI plugin system still needs the shell to hand each contribution only its slice (the Bundle does that by construction).
4. **a11y.** `Item.group` draws `ul role=list` with an `aria-label` and keyed `li`s; `Button` keeps focus when disabled (`aria-disabled`) and has `busy`; `Input` comes from `@foldkit/ui`. The 44 px touch targets still come from [index.html](index.html): the recipes' default rung is 36 px.
5. **HMR.** Editing the bundled module behaves like any other UI module (full reload, Model restored, draft kept); latency unchanged.
6. **Bundle size.** +51 kB gzip, see above. Acceptable for an application shell, not for an embeddable widget.
7. **Peer-version risk.** Every Foldkit minor can break the `^0.x` peer range again; the override has to move with each Foldkit bump, and a real break (types or runtime) would force pinning Foldkit back to what Foldkit Plus supports.
8. **Maintenance.** Community 0.x packages, four days old, fast minor churn (`foldkit-mixins` is at 0.28). Pin exactly, keep the surface used small (Bundle, Surface, a few widgets and recipes), and be ready to vendor `foldkit-bundle` (16 kB, no state of its own) if upstream stalls.

| Package                                                               | Status                 | Why                                                                                                                                                                         |
| --------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `foldkit-bundle`                                                      | **Adopted**            | The shape of a UI plugin contribution: a plugin ships a Bundle, the shell places it.                                                                                        |
| `foldkit-surface`                                                     | **Adopted**            | Each contribution's reads and Messages as data, validated at startup.                                                                                                       |
| `foldkit-mixins`, `foldkit-mixins-ui`                                 | **Adopted** (baseline) | Accessible widgets, recipes and theme tokens without copying markup; most of the size cost.                                                                                 |
| `foldkit-agent` + `-mcp` / `-webmcp` / `-a2a`                         | Defer                  | Would add a second capability registry next to kernel operations.                                                                                                           |
| `foldkit-remote`, `foldkit-sync`, `foldkit-durable`, `foldkit-entity` | Reject for now         | Their own server-data contract parallel to kernel operations and subscriptions; kernel operations stay the only data path. Revisit `foldkit-sync` only for offline editing. |

## Proposed kernel changes

1. **Restart only what changed.** On reload, restart an `onGenerationChange: 'restart'` stream only when its compiled plan hash differs (`explain.ts` already hashes plans). Cuts the snapshot fan-out of limitation 3.
2. ~~Say what changed.~~ Done in the kernel (`GenerationInfo.changes { added, removed, changed }`); the `Generation` frame does not carry it to the page yet.
3. **A transport package.** The dispatch half is adopted (`kernel.invokeEncoded` / `streamEncoded` and `WireError` replaced the copied dispatcher and its `any`-typed kind aliases). The frame protocol and the typed browser `KernelClient` are still duplicated with poc/multiplayer; move them into `packages/` so every UI and peer shares one wire protocol.
4. **A plugin loader package.** Port `poc/hmr/src/hot-plugins.ts` with per-file reload, and report `Kept` reasons to connected clients (a `Generation` frame with a diagnostic), so a broken server edit is visible in the browser.
