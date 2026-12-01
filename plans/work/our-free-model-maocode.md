> Status (2026-12-01): **Landed** for the setup helper and its proof. `tooling/our-free-model/catalog.ts` emits one
> `models.accounts` stanza from the audited gateway roster, `tooling/our-free-model/test/catalog.system.test.ts` proves it
> against a real loopback server, and the plan below records the pin, the live transcript and the limits.
> Not done: a CLI verb (needs a registry operation), the models-plugins `Secrets` gap found while writing it (below), and
> the plan row in `plans/work/README.md#roadmap` (the executor's `Own` list did not include it).

# Our Free Model: the free roster as one `models.accounts` stanza

Adopt: the standalone local service of [Our Free Model](https://github.com/Ebony-Vinyl/dsh-our-free-model) (MIT), which
speaks OpenAI-compatible `/v1/models` and `/v1/chat/completions` on loopback, keeps its own data directory and mints its
own API key. maocode keeps its generic OpenAI-compatible provider, its picker and its thread model plumbing; the only new
piece is a setup helper that reads the gateway's bounded `/v1/models` answer and emits the account row.

Rejected, with reasons:

1. **Channel logins** (LobsterAI, Qoder, TRAE, Cline, Loomy, Raccoon, MiniMax, ZCode, Gemini) and the **account pool,
   credits, check-ins, renewal and backups**: they copy per-user credentials into a third place, which is the one thing
   the golden rules forbid. This route uses only the two keyless lanes.
2. **EAC** (the upstream "original GitHub authorization" lane) and every relay/LAN relay: a second authorization system
   and a second listener, neither of which a maocode installation should own.
3. **The updater and hot reload**: two plugin lifecycles over one directory; maocode already has make-before-break.
4. **`stealth/glyph-cluster`**: Kilo lists it in its free-pool slice without a free marker, and upstream's own keyless
   tables do not name it, so it may be a paid id that answers 401 keyless. Not pinned: reported as ignored instead.

## The pin

| What | Value |
| --- | --- |
| Repository | `Ebony-Vinyl/dsh-our-free-model` (MIT) |
| Release / revision | `2.9.2` / `2a4581aa039a5786322dd682a82184bb565f5679` |
| Audited on | 2026-12-01 |
| Standalone entry | `packages/standalone/cli.mjs` (`npm run start:standalone -- --port 0 --data-dir <scratch>`) |
| Listener | `GET /v1/models`, `Authorization: Bearer <forwardKey>` from the data directory's `settings.json` |
| Lanes this route may use | `channel: 'anonymous'` (keyless free) and `channel: 'kilo'` (Kilo's `isFree` pool) |

`sources read`: `src/forward.js` (the keyed `/v1/models` route, `{ object: 'list', data: [...] }`), `src/catalog.js`
(`isFreeLane`, `ALWAYS_FREE`, the free-lane roster), `src/kilo.js` (the Kilo base and its `isFree` slice),
`packages/standalone/README.md` (default port 18900, `OFM_HOME`/`--data-dir`, management page loopback-only, the LAN relay
is a separate opt-in and never opens the management page).

23 pinned ids (`tooling/our-free-model/catalog.ts`, `pinnedModels`):

- anonymous: `big-pickle`, `deepseek-v4.1-flash-free`, `mimo-v2.6-flash-free`, `nemotron-3.5-super-vl-free`,
  `nemotron-3.5-lightning-free`, `iceman-free`, `beam-free`, `flint-40b-free`, `jev-1.13-free`, `hy4-flash-free`,
  `seaglass-alpha-free`
- kilo: `kilo-auto/free`, `scaledown/toolcall:free`, `baidu/ernie-5.5-flash-preview:free`, `liquid/lfm-3-1.7b:free`,
  `particle-ai/particle-1:free`, `recursive/flint-v1.0:free`, `nvidia/nemotron-3.5-super-vl:free`,
  `nvidia/nemotron-3.5-lightning:free`, `nvidia/nemotron-3-ultra-550b-a55b:free`,
  `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`, `openrouter/free`, `reflection/beam-free`

## What the helper does

`discoverFreeAccount({ endpoint, apiKey, secretRef?, maxBytes?, maxRows? })` (effect `HttpClient`) either returns the
stanza or fails with `SetupRefused { reason, message, hint }`, and never both:

1. The endpoint must be `http(s)://127.0.0.1|localhost|[::1]:<port>/v1` with no query, fragment or userinfo. A LAN
   address, a wildcard bind (`0.0.0.0`, `[::]`), a public host or a base that is not `/v1` is refused **before any
   request**, so the key is never sent to a host the helper did not check.
2. An empty key is refused before the request: the hint names the standalone key file and the `secret:` reference.
3. A 3xx answer, a followed redirect (`response.redirected`, or a final URL that is not the endpoint) or a non-2xx answer
   fails: `redirect`, `unauthenticated` (401/403), `unreachable` (transport or other status).
4. The body is read through a byte bound (`content-length` first, then a streaming fold, 256 KiB default) and a row bound
   (500 default); the decoded shape is `{ object?: 'list', data: [{ id, channel?, x_ofm_channel? }] }` via Effect Schema.
5. Rows are matched against the pin: an id outside it is `not-pinned`, a row whose declared lane differs from the pinned
   lane is `lane-mismatch`. The stanza lists the pins the gateway served, in **pinned order**, so two runs on one revision
   emit one stanza. Slashes and `:free` stay exactly as upstream names them.
6. No pinned id served → `empty`; the message names the pinned revision rather than substituting a paid lookalike.
7. The emitted row is `{ id: 'our-free-model', provider: 'our-free-model', apiKey: 'secret:OUR_FREE_MODEL_KEY',
   baseUrl: '<loopback>/v1', models: [...] }`: a custom provider, so `plugins/models/src/providers.ts` already wires it
   through `openAiCompatibleProvider` and `models.list` shows `our-free-model/<upstream id>`. Nothing writes config.

## Evidence

Red first (unchanged tree, helper absent):

```
$ pnpm exec vitest run tooling/our-free-model/test/catalog.system.test.ts
Error: Cannot find module '../catalog.ts' imported from …/tooling/our-free-model/test/catalog.system.test.ts
 Test Files  1 failed (1)      Tests  no tests
```

Green, with `plugins/models/test/providers.test.ts` on the same run:

```
$ pnpm exec vitest run tooling/our-free-model/test/catalog.system.test.ts plugins/models/test/providers.test.ts
 ✓ unit   plugins/models/test/providers.test.ts (5 tests) 56ms
 ✓ system tooling/our-free-model/test/catalog.system.test.ts (8 tests) 194ms
 Test Files  2 passed (2)      Tests  13 passed (13)
```

`node --run typecheck` → whole repository (a `tooling/` file is outside every workspace package), green.
`node --run lint`, `node --run fmt:check`, `node --run regen -- --check`, `node --run features:check` → green.

The file lives in `tooling/our-free-model/test/` because that is the only shape vitest's `system` project collects
(`tooling/*/test/**/*.system.test.ts`); `tooling/our-free-model/catalog.system.test.ts` matches no project's `include`,
and `pnpm exec vitest run` on it exits 1 with "No test files found".

### Live transcript (real gateway, scratch data directory, 2026-12-01)

```
$ node packages/standalone/cli.mjs --port 0 --data-dir /tmp/ofm-live
our-free-model-standalone 2.9.2
API：http://127.0.0.1:40673/v1
$ curl -H "authorization: Bearer $KEY" http://127.0.0.1:40673/v1/models      → 200, 25 rows
$ curl http://127.0.0.1:40673/v1/models                                      → 401
$ curl http://127.0.0.1:40673/health                                         → 200 {"capabilities":{"anonymous":true,"kilo":true,…}}
```

`discoverFreeAccount` against it emitted the stanza with `baseUrl: http://127.0.0.1:40673/v1`, 23 pinned ids served,
`absent: []`, and `ignored: [stealth/glyph-cluster (not-pinned), combo:recommended-free (not-pinned)]` — a combo row and
the unpinned Kilo row, dropped while the 23 confirmed free ids went through. The key stayed out of every value.

One harmless real turn per family (`"Reply with the single word: pong"`, `max_tokens: 16`):

| Upstream id | Result |
| --- | --- |
| `kilo-auto/free` | **200** `pong` in 1.8 s, `usage {prompt 24, completion 22, reasoning 18}` |
| `deepseek-v4.1-flash-free` | **502** `OpenCode 免费车道推理需要本机 Bun` — the anonymous lane needs a local Bun; absent on this machine |
| `mimo-v2.6-flash-free` | same 502 (Bun gate) |
| `nemotron-3.5-lightning-free` | same 502 (Bun gate) |
| `big-pickle` | same 502 (Bun gate) |

So: the anonymous free lane is **absent** here until Bun is installed, and this route reports it absent rather than
substituting a paid id. `bun` is not on this machine; installing a runtime was outside this work order. The upstream's
own cached availability file (`~/.dsh/our-free-model/availability.json`, 2026-12-01) independently records
`mimo-v2.6-flash-free` and `nemotron-3.5-lightning-free` as `throttled` ("Free usage limit reached… subscribe to OpenCode
Go"), and `mimo-v2.5-free`, `ling-3.0-flash-fin-free`, `nemotron-3-ultra-free`, `space-bunny-free` as `unavailable`: the
free pool is rate-limited and churns, which the caveat below states.

## Caveats to state before anyone uses this

1. Free is not private. The upstream model cards and the Kilo lane's own comments say free-pool prompts may be logged
   upstream and used to improve the provider's services. Send nothing sensitive; this is not a confidential route.
2. The roster churns (ids appear, retire or go region-limited) and the free pool is rate-limited with 429s. The pin is
   dated on purpose; a stale pin shows up as `absent` entries, never as a paid model.
3. `OUR_FREE_MODEL_KEY` is the gateway's own key (the standalone's `forwardKey`), not a DSH or provider token, and it is
   a `secret:` reference in config: `mao secrets set OUR_FREE_MODEL_KEY` or export the variable.
4. The LAN relay is not this route. Everything here refuses a non-loopback endpoint.

## Found on the way, not fixed here

`modelProviderPlugins` (`plugins/models/src/providers.ts`) builds each provider's setup with only `ModelsConfig` and the
fetch client (`withSetupServices`), while `provider.ts` reads `Secrets` at setup time (`Effect.serviceOption(Secrets)`).
A kernel wired through `modelsPlugins` therefore resolves `secret:` references in a context without `Secrets`; the tests
that exercise a real key (`plugins/models/test/http-providers.test.ts`) build the kernel from `modelsPlugin()` and a raw
provider instead, so nothing covers the production wiring. This plan's system test provides `Secrets` and the
`ConfigProvider` at the kernel and call boundaries, which works around it; the wiring itself wants its own fix and its own
regression test outside this work order's `Own` list.

## Not done (named, not dropped)

1. **A CLI verb.** "Everything exposed is exposed on every channel" wants `mao` / MCP / palette entry for this helper, which
   means a registry operation (`models.freeAccount.discover` or a plugin-owned operation) rather than a `tooling/` script.
   That is a plugin change, not a tooling one.
2. **The plan row** in `plans/work/README.md#roadmap` (executor `Own` list) and a `VISION.md` line — the batch's ledger
   rules forbid the executor editing shared ledgers.
3. **Bun-gated anonymous lane**: with Bun present, the same turn table should be re-recorded; today only Kilo answers.
