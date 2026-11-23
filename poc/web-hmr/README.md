# PoC: Foldkit web UI as a plugin, with hot reload of UI and server plugins

Proves the frontend half of the HMR requirement ([poc/hmr](../hmr) proves the server half): a Foldkit UI talks to the kernel only through operations over one WebSocket, a UI edit keeps the Model, and a server plugin edit changes live data without touching the page or the socket.

## What it shows

The [test](test/web-hmr.test.ts) starts the real dev entry ([dev.ts](src/dev.ts), the same process `pnpm run dev` runs), drives it with Playwright Chromium at 390 px, and edits files on disk:

1. **Server plugin edit.** [titles.plugin.ts](plugins/titles.plugin.ts) contributes a `finalize` to `threads.watch` that prefixes titles. Rewriting its prefix (`#` → `[v2]` → `[v3]` → `[v4]`) makes [poc/hmr's hot plugins](../hmr/src/hot-plugins.ts) (`hot.watch`) build a new kernel generation; `threads.watch` (`onGenerationChange: 'restart'`) restarts on it, and the page shows the new titles. Asserted: no page reload (a DOM marker survives), the browser opened **one** kernel WebSocket, the server accepted **one** connection (`GET /stats`), the page reports `connection c1 · generation N` with N ≥ 5.
2. **UI edit.** Rewriting the heading in [heading.ts](src/web/heading.ts) three times while the draft input holds unsent text. `@foldkit/vite-plugin` reloads the page and restores the Model: the draft `unsent draft` is still in the input after each edit, and the threads come back from the server.
3. **Falsified:** with `onGenerationChange: 'keep'` on `threads.watch`, the server-edit step times out (the old subscription keeps the old finalize).

Screenshots: [01-initial.png](artifacts/01-initial.png), [02-after-server-plugin-edit.png](artifacts/02-after-server-plugin-edit.png), [03-after-ui-edit.png](artifacts/03-after-ui-edit.png).

### Edit → visible latency

Apple M4, 24 GB, Node 24.11.1, headless Chromium (Playwright 1.65.1). From `writeFile` to the expected text in the DOM (polled every animation frame), 3 edits per run, 5 runs:

| Edit                          | Samples (ms) | Median per run |
| ----------------------------- | ------------ | -------------- |
| Server plugin (`*.plugin.ts`) | 65–78        | **66–67 ms**   |
| UI module (Foldkit view)      | 143–274      | **151–254 ms** |

The server path includes poc/hmr's 30 ms watcher debounce; the reload itself takes ~6 ms. After the move to Effect platform services one run measured server 66–71 ms (median 66 ms) and UI 148–199 ms (median 150 ms): unchanged. The UI path is a full page reload: Vite module fetch, Foldkit boot, Model restore, new kernel WebSocket and the first `threads.watch` element.

## How it fits together

1. [contracts.ts](src/contracts.ts): `threads.create` (mutation) and `threads.watch` (subscription), Effect Schema contracts shared by server, plugins and browser. Plugins import them as `@maocode/poc-web-hmr/contracts` (package self-reference), so a plugin file works from any directory.
2. [threads-plugin.ts](src/threads-plugin.ts): the stable base plugin. Its store is created outside `setup`, which reruns on every generation.
3. [kernel-server.ts](src/kernel-server.ts): the generic operation-over-WebSocket bridge from poc/multiplayer (decode input with the operation Schema, encode output with it), plus `Welcome` and `Generation` frames so the page can show which connection and generation it sees.
4. [kernel-client.ts](src/web/kernel-client.ts): a `KernelClient` service (`invoke`, `stream`, typed by `OperationDef`) provided to the Foldkit runtime as `resources`. One socket per page, multiplexed by request id.
5. [main.ts](src/web/main.ts): the Foldkit program. `threads.watch` is a Foldkit Subscription; **New thread** is a Command that invokes `threads.create`. No business logic in the UI.

## Platform

No `node:*` imports except one: `createServer` from `node:http`, passed to `NodeHttpServer.make` in [kernel-server.ts](src/kernel-server.ts) (no factory-free variant exists in `@effect/platform-node` 4.1.5).

1. Server: `effect/http` on `NodeHttpServer.make`; the kernel socket is `HttpServerRequest.upgrade`, read with `Socket.readerString`. `GET /stats` is an `HttpServerResponse.jsonUnsafe`. `websocket: { clientTracking: false }` avoids a shutdown deadlock in `NodeHttpServer` (see poc/multiplayer's README).
2. Browser: [kernel-client.ts](src/web/kernel-client.ts) uses `Socket.makeWebSocket`; [entry.ts](src/web/entry.ts) provides `BrowserSocket.layerWebSocketConstructor`.
3. [dev.ts](src/dev.ts): flags through `effect/cli` (`Command`, `Flag`), paths through `Path`, run with `NodeRuntime.runMain` and `NodeServices.layer` + `Digest.layerWebCrypto` (poc/hmr's history hashes plugin versions). Vite stays a Promise API behind `Effect.acquireRelease`. New flag `--history` (default `.runtime/history`).
4. Test: `ChildProcess.make` for the dev process (killed when the scope closes), `FileSystem` for the edits, `HttpClient` + `FetchHttpClient.layer` for `/stats`, all from `it.layer(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))`. Playwright stays a Promise API.
5. The package no longer depends on `ws` directly.

## Run

```sh
pnpm exec playwright install chromium   # once
pnpm exec vitest run poc/web-hmr        # the proof
pnpm --filter @maocode/poc-web-hmr run dev   # by hand: http://127.0.0.1:5173, edit plugins/*.plugin.ts or src/web/*
```

The test clears `.runtime/` (gitignored), copies `plugins/titles.plugin.ts` into `.runtime/plugins/`, keeps plugin history in `.runtime/history/`, and restores `src/web/heading.ts` when it finishes.

## What `@foldkit/vite-plugin` preserves, and what it does not

It is **not** module-level HMR. On any change to a module in the browser graph, `handleHotUpdate` sends `full-reload`; the runtime flushes the encoded Model to the Vite server on `vite:beforeFullReload`, and the next boot asks for it back and skips `init`. Consequences, all observed or read in `foldkit@0.171.0` / `@foldkit/vite-plugin@0.29.1`:

1. **The Model survives; nothing else does.** Resources (our kernel socket), Subscriptions and in-flight Commands restart. Every UI edit opens a new kernel connection (`kernelReconnectsCausedByUiEdits: 3`). Server state is fine because `threads.watch` re-emits the snapshot.
2. **A Model schema change drops the state silently.** If the preserved Model no longer decodes against the edited `Model` Schema, the runtime falls back to `init` (`runtime.js`, `onFailure: () => runInit`).
3. **The container needs an `id`** for preservation; a manual refresh clears it.
4. Files outside the browser module graph (the server plugins) never trigger a page reload, so the two reload paths stay independent.

## Limitations

1. Server plugin limits are poc/hmr's: Node never unloads the old modules; all plugin files reload together.
2. A Model restore replays no in-flight `threads.create`: a click whose reply was in flight during a UI reload creates the thread, but the page only sees it through `threads.watch`.
3. `threads.watch` restarts on every generation, even when its compiled plan did not change; every subscriber gets a full snapshot on each reload.
4. No authentication, loopback only; the kernel URL reaches the page through an injected `<meta>` tag (a Vite `ws` proxy logged `ECONNRESET` on every reload and added a hop).
5. The UI is a single Foldkit program, not yet composed from UI contributions of several plugins.

## Foldkit Plus: recommendation

Evaluated from the npm READMEs and [foldkit-plus.pages.dev](https://foldkit-plus.pages.dev/), not installed. All packages are community-maintained (`doeixd/foldkit-plus`, "not affiliated with the Foldkit maintainers"), 0.x, MIT, released 2026-11-19. **Blocker today:** every package peers `foldkit: ^0.170.0`, which excludes the pinned `0.171.0` (`semver.satisfies('0.171.0', '^0.170.0') === false`); the setup command itself uses `--legacy-peer-deps`.

| Package                                                               | Verdict                                  | Why                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `foldkit-bundle`                                                      | **Adopt first** (once peers allow 0.171) | Packages a Submodel (Model, Message, init, update, subscriptions, resources, view) once and places it in a parent through a Link. That is the shape of a UI plugin contribution: a plugin ships a Bundle, the shell places it. Peers only `effect` + `foldkit`, no state of its own. |
| `foldkit-surface`                                                     | Adopt with bundle                        | Declares which Model fields a feature reads and which Messages it may send, derived from the Model Schema, inspectable without running. Lets the shell validate that two UI plugins do not claim the same Model path. Small (entity, metadata).                                      |
| `foldkit-mixins`, `foldkit-mixins-ui`                                 | Candidate, later                         | Typed slots for styling and behavior instead of prop growth; ~90 widgets over `@foldkit/ui`. Worth it when the design system starts; heavy (`vite` peer, primitives, media).                                                                                                         |
| `foldkit-agent` + `-mcp` / `-webmcp` / `-a2a`                         | Defer                                    | Exposes UI Messages as agent tools. maocode already gives agents every capability as a kernel operation; this would add a second capability registry. Only UI-local state (selection, draft) is missing, and that is a later question.                                               |
| `foldkit-remote`, `foldkit-sync`, `foldkit-durable`, `foldkit-entity` | Reject for now                           | Their own server-data contract (entities, RPC queries, journal) parallel to kernel operations and subscriptions. Revisit `foldkit-sync` only for offline editing.                                                                                                                    |

## Proposed kernel changes

1. **Restart only what changed.** On reload, restart an `onGenerationChange: 'restart'` stream only when its compiled plan hash differs (`explain.ts` already hashes plans). Cuts the snapshot fan-out of limitation 3.
2. **Say what changed.** Add the added, removed and changed plugin ids to `GenerationInfo`, so a UI or log can show "titles 1.0.0 reloaded" instead of a bare generation number.
3. **A transport package.** The dispatcher here and in poc/multiplayer is the same generic bridge; move it and a typed browser `KernelClient` into `packages/` so every UI and peer shares one wire protocol.
4. **A plugin loader package.** Port `poc/hmr/src/hot-plugins.ts` with per-file reload, and report `Kept` reasons to connected clients (a `Generation` frame with a diagnostic), so a broken server edit is visible in the browser.
