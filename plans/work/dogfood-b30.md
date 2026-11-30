# dogfood B30: the knip sweep over `plugins/relay` (2026-11-30)

The knip part of the dogfood recipe, on the one plugin whose cap the `--write` pass never lowered. One commit per
step: the caps at 0 (red), the six value exports, the four types, then the report. The same table is in
`~/notes-gb30-dogfood-knip-relay.md`.

**Task (verbatim).** Dogfood recipe. Task: the knip recipe on `plugins/relay` (`exports` 6), pasted verbatim, caps to
0, red, deletes, green, one commit per step; `src/ui/**`, `src/plugin.ts` and `package.json` belong to batch S5 and
are reported, not edited.

**Who ran it.** The fleet executor in this worktree, with the repository's own gates. `mao` 0.0.1 is on `PATH`, but
driving maocode's agent loop spends provider tokens and this order authorizes none, so what is recorded below is the
tooling's friction, not the loop's (finding 8).

**Red, on unchanged source** — `tooling/knip/caps.json` with `"plugins/relay exports": 0` and `"plugins/relay types": 0`,
`node tooling/knip/main.ts`:

```text
over cap: plugins/relay exports 6 > 0
  plugins/relay/src/client.ts:22 unused exports parseRelayUrl
  plugins/relay/src/client.ts:22 unused exports relayUrlOf
  plugins/relay/src/hub.ts:14 unused exports relayProtocol
  plugins/relay/src/hub.ts:24 unused exports RelayToHost
  plugins/relay/src/hub.ts:34 unused exports decodeHostFrame
  plugins/relay/src/hub.ts:35 unused exports encodeRelayFrame
over cap: plugins/relay types 4 > 0
  plugins/relay/src/client.ts:194 unused types PairResult
  plugins/relay/src/hub.ts:117 unused types HubConnection
  plugins/relay/src/node.ts:7 unused types RelayServer
  plugins/relay/src/carrier.ts:81 unused types DirectListening
Delete the unused file, export, type or dependency listed above (each names its file and line), or declare the file as
an entry in knip.jsonc when something launches it by path. Never raise a cap to pass: lower it with `node
tooling/knip/main.ts --write` after removing findings.
```

**Green, after the ten deletions** — `node tooling/knip/main.ts`:

```text
knip: 356 unused files, exports, types and dependencies, all within caps. 9 cap(s) can go down: run with --write.
```

366 findings on `main@origin`, 356 here; `plugins/relay` reports 0 exports and 0 types against caps of 0.

## What the ten findings were

Not one of them is dead code. Each is an `export` keyword on a declaration its own file uses, and nothing outside
that file names it:

| Finding                                 | Used by                                   | Deleted       |
| --------------------------------------- | ----------------------------------------- | ------------- |
| `client.ts:22` `parseRelayUrl`          | `client.ts`, `link.ts`, `index.ts`, tests | the re-export |
| `client.ts:22` `relayUrlOf`             | same                                      | the re-export |
| `hub.ts:14` `relayProtocol`             | `hub.ts` challenge payloads (:78, :90)    | `export`      |
| `hub.ts:24` `RelayToHost` (schema+type) | `hub.ts` frame codec (:179, :180)         | `export`      |
| `hub.ts:34` `decodeHostFrame`           | `hub.ts:212`                              | `export`      |
| `hub.ts:35` `encodeRelayFrame`          | `hub.ts:180,194,225-228`                  | `export`      |
| `client.ts:194` `PairResult`            | `client.ts:236,297`                       | `export`      |
| `hub.ts:117` `HubConnection`            | `hub.ts:123,125,255,271`                  | `export`      |
| `node.ts:7` `RelayServer`               | `node.ts:28`                              | `export`      |
| `carrier.ts:81` `DirectListening`       | `carrier.ts:96`                           | `export`      |

`client.ts:22` is the one genuine duplicate: it re-exported `link.ts`'s `parseRelayUrl`/`relayUrlOf`, which `index.ts`
already carries and `test/qr.test.ts` imports from `link.ts` directly; `PairingLinks` and `PairingLink` on the same
line stay, because `apps/web/src/web/pair.ts` imports them from `@maocode/relay/client`. The two deletions are one
commit per kind; the trap held — `src/channel.ts` is untouched, `git diff 48f3f875..HEAD` names only
`carrier.ts`, `client.ts`, `hub.ts`, `node.ts` and (below) `cli/relay.ts` plus the two caps rows.

## The red the sweep found in its own landing set, and the fix

`pnpm exec vitest run plugins/relay/test` was red on the second run, on a test this sweep does not touch:

```text
FAIL plugins/relay/test/disabled.test.ts > a relay that is not enabled > names `mao web login` first, and keeps the
relay settings for pairing another device over the internet
AssertionError: the local path comes first: expected 257 to be below 5
```

`0c07a3b9` (fix(cli): guide a pasted invitation and a disabled relay to a runnable command) rewrote
`requireRelay`'s hint to lead with `mao config set relay.url …` and moved the `mao web login` sentence to the end,
which inverts the order `disabled.test.ts` has guarded since `20cc13f1`. The rewrite's reason — never name a config
key to hand-edit — is kept: the hint now leads with `mao web login` (the route that needs no relay) and the far
route follows, still spelled with `mao config set`. Green: `pnpm exec vitest run
plugins/relay/test/disabled.test.ts apps/cli/test/federation-guidance.test.ts` → 5 passed.

## Gates

- `node --run typecheck` → current (`tooling/knip/caps.json is outside every workspace package`).
- `node --run lint` → 0 errors, 942 warnings within caps, no cycles, knip 356 within caps.
- `node --run fmt:check` → all 3976 files formatted.
- `node --run regen -- --check` → every generated file current.
- `node --run features:check` → the same 298 `uncovered …` rows as `main@origin` (no relay row changed; nothing
  user-visible moved, so no `features.json` or VISION edit).
- `pnpm exec vitest run plugins/relay/test tooling/knip/test/knip.test.ts` → 20 files, 72 tests passed.

**Verified:** `pnpm exec vitest run plugins/relay/test tooling/knip/test/knip.test.ts` → 72 passed;
`node tooling/knip/main.ts` → 356 within caps, `plugins/relay` at 0/0.
**Unverified:** the Cloudflare relay path — `deploy/src/relay-object.ts` imports `makeRelayHub`, `Rendezvous` and
`RelayPeer` from `@maocode/relay/hub` and none of the ten names, and no workerd test was run here.

| #  | Friction                                                                                                                                                                                                                                                                                                                                                            | Severity | Evidence                                                                                              | Cheapest fix, and the seam                                                                                                                                                                                                                                                                                                                       |
| -- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1  | The recipe cannot be executed as written: `caps to 0` needs `tooling/knip/caps.json`, and batch B's dispatch says the lead owns that file. An executor must either break its own rule or fake the red                                                                                                                                                               | High     | this order's `Own:` against its recipe; `tooling/knip/caps.json:81-82`                                 | Give a knip-sweep order `tooling/knip/caps.json` in `Own:` limited to its own two rows (as every dogfood order needs `plans/work/README.md`, finding 2), and keep the lead for the merge. Seam: the order template, not the gate.                                                                                                                |
| 2  | `plans/work/README.md` is outside `Own:` while the same order requires a row for every new `plans/work` file — a dogfood report cannot satisfy both (repeat of U30 finding 6, still unfixed)                                                                                                                                                                        | Low      | this order's rule against its `Own:`; the row added for this file                                      | Name `plans/work/README.md` in every dogfood order's `Own:`. Seam: the order template.                                                                                                                                                                                                                                                          |
| 3  | The gate's hint reads "Delete the unused file, export, type or dependency", so ten findings that are all one `export` keyword read as ten deletions. Nothing says an export whose only importer is its own file is a dropped keyword, not dead code                                                                                                                  | Medium   | `tooling/knip/gate.ts:68`; all ten findings above                                                      | Append one sentence: "an export this file's own declarations import is one keyword: drop `export`, keep the declaration". Seam: the hint string, no behaviour change.                                                                                                                                                                            |
| 4  | `--write` is all-or-nothing: lowering `plugins/relay`'s two rows to the counts also rewrote `apps/web` (18→8 exports), `packages/docklayout` (14→10), `plugins/mcp` (8→7), `plugins/observability` (2→1) and dropped six zero rows — nine caps in four workspaces other orders own                                                                                   | Medium   | a `node tooling/knip/main.ts --write` run on this tree, reverted; `tooling/knip/gate.ts:58`            | A `--write --workspace plugins/relay` that lowers only the keys it names. Seam: the ratchet's write, shared with `lint-ratchet`.                                                                                                                                                                                                                 |
| 5  | A type a public function returns can be un-exported without any checker noticing, and the README then names a symbol a caller cannot import: `plugins/relay/README.md:191` documents `PairResult.path` and `:200` `PairResult.reaches`, both now module-private                                                                                                      | Medium   | `plugins/relay/README.md:191,200`; `plugins/relay/src/client.ts:194`                                  | Keep the type exported when it appears in an exported signature (knip would still count it, so it needs a cap), or let the README say "the credentials `pairDevice` returns" instead of naming the type. Seam: the README, which this order's `Own:` excludes — hence a finding, not an edit.                                                     |
| 6  | AGENTS.md describes a focused loop that does not exist: `node --run check` is `typecheck && lint && fmt:check && test` (the whole suite, no `lint:changed`), and there is no `test:select` script. The documented fallback, `pnpm exec vitest related plugins/relay/src/cli/relay.ts --run`, had not finished after 120 s on this machine, so the author of `0c07a3b9` ran a hand-picked list and landed finding 7 | Medium   | `AGENTS.md:92`; `package.json:7`; `timeout 120 pnpm exec vitest related plugins/relay/src/cli/relay.ts --run --project unit` (stopped) | Make `check` do what AGENTS.md says, or make AGENTS.md describe `check` as it is and point the focused loop at `pnpm exec vitest run <package>/test`. Seam: the `check` script or the sentence.                                                                                                        |
| 7  | A hint-string rewrite landed red: `0c07a3b9` changed `requireRelay`'s sentence order and left `plugins/relay/test/disabled.test.ts` asserting the old order, so `main@origin`'s relay unit suite has one failing test                                                                                                                                                 | High     | red and fix above; `git log -S 'A browser on this machine needs none of that'`                        | A package's own suite belongs in any change to a string a test asserts; the cheapest automatic guard is the `check` repair in finding 6. Fixed here inside `Own:`.                                                                                                                                                                              |
| 8  | A dogfood order dispatched to a fleet executor cannot dogfood what it names: "maocode's agent sweeps" needs the agent loop and a token budget this order does not grant, so the session proves the tooling and not the harness                                                                       | Low      | `which mao` → `/home/astahmer/.local/bin/mao`, `mao 0.0.1`, never invoked with a task                    | Say which executor runs the dogfood (fleet or `mao`), and for a fleet run add what the loop would have shown (`mao traces list` on the sweep). Seam: the order template.                                                                                                                                                                          |
| 9  | `node node_modules/.bin/knip --version` is a `SyntaxError: Invalid or unexpected token`: the bin is a shell shim, and this repository teaches `node <path>` for everything. `gate.ts` spawns it as an executable, so only a human or an agent reading the source trips                                       | Low      | `node_modules/.bin/knip:2` (`# Resolve $0 through symlinks …`)                                          | Say `pnpm exec knip` in the finding text (the READMEs already do). Seam: the hint string.                                                                                                                                                                                                                                                        |

**Fit.** The seam the recipe names held, but it was the wrong seam for what the findings were: zero dead files, zero
unused dependencies, ten `export` keywords and one duplicated re-export. The swept plugin's own suite was red before
the sweep started (`0c07a3b9`), which the sweep is the only thing that would have noticed: `plugins/relay` was the
one plugin whose cap had no slack, so it was the one workspace whose gate could not be tightened at all.
