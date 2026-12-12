# poc/interop — language-neutral contracts (P11)

Proves charter invariant **P11** (`MUST`, [plans/02-kernel-plugins.md](../../plans/02-kernel-plugins.md#languages)): operation contracts are Effect Schema and therefore serialize to another process and another language, both as **plugin** (contribution in Python) and as **caller** (Python client).

## Scenario

Plugin set: `notes` (TS, owns 4 contracts: `text.slugify` query, `notes.create` mutation with typed error `NoteRejected`, `notes.list` query, `notes.watch` subscription) + `py-text` (Python, stdio).

1. **Contract manifest.** [manifest.ts](src/manifest.ts) turns every `OperationDef` into JSON Schema draft 2020-12 with `Schema.toJsonSchemaDocument` (one standalone resource per input/output/error, `$id` + `$defs`), plus kind, description, `onGenerationChange` and a sha256 fingerprint of the wire contract. Checked in as [contracts.manifest.json](contracts.manifest.json); also served at `GET /manifest`.
2. **Stdio JSON-RPC plugin host.** [stdio-plugin-host.ts](src/stdio-plugin-host.ts): `stdioPlugin({ command, args, contracts })` (an Effect that captures the `ChildProcessSpawner` and returns the `Plugin`) spawns the process inside the plugin `Scope` with `effect/process` (`ChildProcess.make` + `ChildProcessSpawner.spawn`; requests go through a `Queue` streamed into stdin, responses are `Stream.splitLines(Stream.decodeText(handle.stdout))`; on close: end the queue = stdin EOF, wait 2 s, then `handle.kill({ killSignal: 'SIGKILL' })`), asks `describe` what it contributes, and binds each entry as a real `impl` or `finalize`. Every crossing is encoded/decoded with `Schema.toCodecJson(operation.input|output|error)`. JSON-RPC code `-32001` + `data` = the operation's typed error, decoded back into the TS error class. Contract breaks become a `StdioContractViolation` defect naming contribution and direction. The Python side is a 90-line stdlib SDK ([notrecode_stdio.py](src/python/notrecode_stdio.py)) + the plugin ([text_plugin.py](src/python/text_plugin.py)): `impl text.slugify` (replaces the TS default) and `finalize notes.create` (normalizes tags, rejects `spam` with `NoteRejected`).
3. **Hot replacement.** No extra code: since the process lives in the plugin scope, `kernel.reload` spawns the new process during the new generation's setup, swaps, and the old process gets EOF only when its generation drained. Python's `ThreadPoolExecutor` finishes pending requests before exiting on EOF.
4. **Python client over HTTP.** [http-gateway.ts](src/http-gateway.ts) (`gatewayApp` served with `HttpServer.serveEffect` on whatever `HttpServer` the entry point provides; tests use `NodeHttpServer.layerTest`) exposes `GET /manifest` and `POST /operations/:id`; caller headers become the kernel `Invocation` (participant + correlation id). [notrecode_client.py](src/python/notrecode_client.py) loads the manifest, validates input before sending and output after receiving with a stdlib JSON Schema subset validator, and maps 4xx errors (kernel errors 400/403/409/500, operation error 422).

## Tests (`test/`, all drive real Python 3.13 subprocesses)

Each Python spawn costs ~0.5 s wall on this macOS machine (process exec, not interpreter work: `python3 -c pass` takes 0.53 s real, 0.03 s CPU), so the tests share and parallelize processes: the three stateless stdio tests share one plugin process, `manifest.test.ts` validates every sample in one Python run, the HTTP client starts alongside the plugin and reads the server URL from stdin, and files run their tests concurrently. In-flight calls are held with explicit signals (`await slow` / `release` in [text_plugin.py](src/python/text_plugin.py)), not sleeps.

| File                                              | Proves                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [manifest.test.ts](test/manifest.test.ts)         | checked-in manifest matches generation; fingerprint changes iff the wire contract changes; **3 validators agree** on valid/invalid samples: Effect decoder, Python validator, and an Effect Schema rebuilt from the manifest (`SchemaRepresentation.fromJsonSchemaDocument`); `$defs` + `pattern`                                                  |
| [stdio-plugin.test.ts](test/stdio-plugin.test.ts) | Python impl wins over TS default (`explain`); Python finalize decorates TS impl; typed domain error round-trips as `NoteRejected`; bad output → `StdioContractViolation`; process lifetime = kernel scope; crash → `StdioPluginExited`; **make-before-break reload**; failing handshake → plugin excluded with diagnostic, TS default serves again |
| [http-gateway.test.ts](test/http-gateway.test.ts) | Python client discovers 4 ops from the manifest, calls TS + Python-implemented ops, local schema rejection, server `InvalidInput` (400), domain error (422); 404 unknown op, 501 for subscription                                                                                                                                                  |

## Run

```sh
pnpm exec vitest run poc/interop          # 13 tests
node poc/interop/src/write-manifest.ts    # regenerate contracts.manifest.json
node poc/interop/bench.ts 5000 200        # stdio vs native overhead; gateway end to end over 200 calls
```

## Measured (Apple M4, Node v24.11.1, Python 3.13.5)

`node bench.ts 5000` (before the Effect-platform migration), same kernel, same op (`text.slugify`), only difference is TS vs Python impl; 200-call warm-up. Three runs:

| Metric                                                  | run 1 (2000 calls) | run 2  | run 3  |
| ------------------------------------------------------- | ------------------ | ------ | ------ |
| native TS, sequential (µs/call)                         | 1.7                | 1.4    | 2.7    |
| Python stdio, sequential (µs/call)                      | 48.7               | 65.0   | 78.4   |
| **stdio overhead, sequential (µs/call)**                | **47**             | **64** | **76** |
| native, concurrency 16 (µs/call)                        | 1.6                | 1.8    | 2.3    |
| Python stdio, concurrency 16 (µs/call)                  | 28.6               | 32.4   | 38.1   |
| `kernel.reload` incl. new Python spawn + handshake (ms) | 69                 | 75     | 103    |

End to end Python client → HTTP → kernel → Python stdio plugin → back (fresh TCP connection per call via `urllib`, both-side schema validation): **692 / 772 / 998 µs/call** over 200 calls (three vitest runs, other test files running in parallel).

After the migration (`effect/process` host), on a machine at load average 15–19, five interleaved runs of the old and new host (`node bench.ts 2000`, old sources restored from the parent revision): sequential stdio overhead median **167 µs old vs 325 µs new** (both ranges 62–313 and 141–471 µs: dominated by load), concurrency-16 median **55 µs old vs 56 µs new**, reload **90 vs 92 ms**. The sequential path may have gained per-call cost from the `Queue` → stdin stream and `Stream.splitLines`, but the noise is larger than the difference; rerun on an idle machine before concluding. End to end through the gateway: 685 µs/call over 200 calls (one vitest run). The tests no longer measure latency; `node bench.ts 500 200` at load average ~16 gave 434 µs/call end to end, 75 µs sequential stdio overhead, 57 ms reload.

Read: a stdio contribution costs ~50–80 µs per call (two JSON encodes, pipe round trip, Python thread hand-off, two Schema codec passes) vs ~2 µs native, i.e. ~30–40×. Fine for hooks, tools and policies around model/tool calls (ms–s), wrong for hot inner loops. Reload is dominated by Python interpreter start (~60 ms), well under the 500 ms HMR budget.

## DX notes

1. `Schema.toJsonSchemaDocument` is good: identifiers become `$defs`, `Int` → `integer` with bounds, `NonEmptyString` → `minLength`, tagged errors → `{ _tag: enum }`. Gotcha: `isPattern` regexes **only export with the `u` flag**; without it the pattern silently disappears from the JSON Schema (the client then under-validates).
2. Optional number fields encode as `anyOf [number, "Infinity"|"-Infinity"|"NaN", null]` (canonical JSON codec). Correct, but other languages must know that payloads are the `toCodecJson` form, so the manifest declares `encoding: "effect-canonical-json"`.
3. Round trip JSON Schema → Effect Schema works (`SchemaRepresentation.fromJsonSchemaDocument`) and agreed with the original on every sample: a non-TS-authored contract could be loaded into the kernel this way.
4. Platform: see [Platform services](#platform-services). The hand-written `node:child_process` host and the 25-line `node:http` → `toWebHandler` bridge were replaced by `effect/process` and `effect/http` + `@effect/platform-node`.
5. Process-in-plugin-scope gives HMR for free; zero kernel changes were needed for (2) and (3).

## Platform services

No `node:*` import in `src/` or `test/`. Code depends on Effect service tags only; layers are provided once at each entry point.

| Need                       | Effect service                                                                                            | Provided by                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Python stdio subprocess    | `effect/process` `ChildProcess.make` + `ChildProcessSpawner` (stdin `Stream`, stdout `Stream`, `kill`)    | `NodeServices.layer`                                                                      |
| HTTP gateway               | `effect/http` `HttpServer.serveEffect`, `HttpServerRequest`, `HttpServerResponse`; tests use `HttpClient` | `NodeHttpServer.layerTest` in tests (127.0.0.1:0); `NodeHttpServer.layer` in a real entry |
| Manifest fingerprint       | `effect/crypto` `Digest.digestHex(Digest.sha256, …)`                                                      | `Digest.layerWebCrypto`                                                                   |
| Paths, temp dirs, file I/O | `Path.fromFileUrl` / `join`, `FileSystem.readFileString` / `writeFileString` / `makeTempDirectoryScoped`  | `NodeServices.layer`                                                                      |

Entry points: [bench.ts](bench.ts) (`NodeServices.layer`), [write-manifest.ts](src/write-manifest.ts) (`NodeRuntime.runMain` + `NodeServices.layer` + `Digest.layerWebCrypto`, guarded by `import.meta.main`), tests (`platform` in [test/python.ts](test/python.ts)).

Consequences:

1. `stdioPlugin` / `pyTextPlugin` are plain plugins whose `setup` requires `ChildProcessSpawner` (and `Path` to locate the script); the entry point provides them once to `makeKernel` and every reload reuses them. (Before the kernel inferred setup services, both were Effects capturing the services when the plugin was defined.)
2. `contractManifest` / `operationContract` are Effects requiring `Digest` (WebCrypto `subtle.digest` is async). Fingerprints are byte-identical: the checked-in manifest did not change.
3. The spawner's own scope release sends SIGTERM immediately, which would cut make-before-break short (Python finishes pending requests on stdin EOF). The host registers its graceful finalizer after `spawn`, so it runs first: EOF, wait 2 s, SIGKILL.
4. Processes are spawned `detached` (own process group), the platform default.

## Limitations

1. Unary only: stdio stream/subscription contributions are refused at handshake (needs notification frames + backpressure); the HTTP gateway returns 501 for them.
2. Python plugins can contribute `impl` and `finalize` only; `admit`/`prepare`/`observe` are the same pattern, `around` needs a callback (`next`) across the pipe.
3. The Python plugin cannot **define** operations: `Plugin.operations` is static and set before `setup`, so contracts come from TS (`contracts` option).
4. A crashed process is not restarted; calls fail with a defect until the next reload. No supervision, no per-call timeout, no stderr capture.
5. Python validator is a subset (type, enum, const, string/number bounds, pattern, items, properties/required/additionalProperties, `$ref` to local `$defs`, anyOf/oneOf/allOf); enough for what Effect emits for these contracts, not general.
6. No auth on the gateway; participant is self-declared via headers (P08 deferred).
7. No contract versioning beyond the fingerprint; no compatibility check between a plugin's expected fingerprint and the host's.

## WASM / Lua feasibility (docs only, nothing installed)

1. **Extism** ([js-sdk README](https://raw.githubusercontent.com/extism/js-sdk/main/README.md)): works in Node, Deno, Bun, browsers and **Cloudflare Workers** using the runtime's own Wasm engine; exports are bytes-in/bytes-out (`plugin.call(name, input)` → `.json()`), host functions give capabilities. That maps 1:1 onto this PoC's wire format: replace the stdio pipe with `plugin.call('invoke', json)` and keep the same `describe`/`invoke` JSON protocol and the same Schema boundary. PDKs exist for Rust, Go, JS, Python, C, Zig, etc. Pre-1.0 ("breaking changes between rc versions"). **Recommended first WASM path.**
2. **WASM Component Model / WIT** (jco): typed interfaces instead of JSON bytes, but every operation's Schema would need a WIT translation and toolchain support per language is uneven. Revisit once JSON-over-Extism shows a measured codec bottleneck.
3. **Lua via wasmoon** ([README](https://raw.githubusercontent.com/ceifa/wasmoon/main/README.md)): official Lua compiled to Wasm, ~130 kB gzipped, JS ↔ Lua function interop, can await promises from Lua (with coroutine caveats). Good fit for in-process `admit`/`prepare`/`finalize` scripts: pass decoded JSON in, decode the result with the operation Schema, same as here. Sandbox = whatever globals we expose. **Recommended for Lua** (fengari is ~25× slower per its own benchmark).
4. Both run in-process, so expect per-call cost between native (~2 µs) and stdio (~60 µs); unmeasured.

## Recommended kernel / plan changes

1. **Let `setup` return operations**, not only contributions (or add `Plugin.contracts` resolved in setup). Out-of-process plugins could then declare contracts from JSON Schema (`fromJsonSchemaDocument`) and P11 would hold in both directions.
2. **Adopted:** `OperationDef.version` exists and is part of the pin identity. **Open:** put manifest export (`contractManifest`) in the kernel or a first-party `contracts` plugin; fingerprint = compatibility key for remote peers and plugins.
3. **Adopted:** the gateway calls `kernel.invokeEncoded(id, body)` and narrows with `isUnaryOperation` only to answer 501 for streams; its own decode, encode, kind guard and error matching are gone.
4. **Adopted:** the gateway maps the `WireError` union's tag to a status (`PlanDrift` → 409) and answers an `OperationFailed` with its already encoded domain error (422). **Open:** `invokeEncoded` decodes and encodes with the operation Schemas' Encoded form, not `Schema.toCodecJson`; identical for these JSON-shaped contracts, but a `Date` or `bigint` field would need a JSON-codec variant for HTTP.
5. **Plan doc**: record in 02-kernel-plugins that payloads cross boundaries in the `Schema.toCodecJson` canonical form, and that `isPattern` needs the `u` flag to export.
6. **Optional**: a per-plugin `placement: 'process'` with supervision (restart-on-crash as a new generation) would belong in a plugin-host plugin, not the kernel.
