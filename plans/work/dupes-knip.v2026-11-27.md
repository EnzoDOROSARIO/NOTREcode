# Duplicates and knip: audit (p-dupes-knip)

Read-only audit of `main@origin` (`xmltvrpy 32ad185d`, "docs(plans): record the verification debt of secret backends and the service
install"), 2026-11-27. Workspace: `/Users/astahmer/dev/maocode-threads/agent-p-dupes-knip` (jj workspace `p-dupes-knip`,
`pnpm install --frozen-lockfile`, 514 packages). Every number below was measured there; the command is given so it can be reproduced.

---

## 1. Knip: maocode vs dshfiles

### 1.1 What each side runs

| | maocode | dshfiles (`~/dev/dshfiles`) |
| --- | --- | --- |
| Wrapper | `tooling/knip/{main,gate,findings,caps}.ts` + `test/knip.test.ts` | none: the `knip` binary, config only |
| Version | knip 6.48.0 (root devDependency) | knip 6.32.2 (in `tooling/dshx`) |
| Command | `node tooling/knip/main.ts` → `knip --reporter json --no-progress --no-exit-code --no-config-hints --cache` | `pnpm --dir tooling/dshx exec knip --directory ../.. --config "$PWD/knip.jsonc" --no-config-hints` |
| Gate | per workspace, per kind **caps** in `caps.json`, judged by the shared `LintRatchet`; `--write` lowers a cap, never raises | knip's exit code: any finding fails, no caps |
| CI | inside `pnpm run lint` (`lint:ratchet && lint:cycles && lint:unused`) | its own step, `pnpm run knip`, in `.github/workflows/check.yml` (repo job) |
| Cost (measured) | 0.5 s warm (`knip: 76 …, all within caps`), 11.7 s cold | 54 s |

### 1.2 Issue kinds

dshfiles sets `include: [files, dependencies, unlisted, binaries, unresolved, catalog, catalogReferences]`. An explicit `include`
**adds to** knip's defaults (`exports, nsExports, types, nsTypes, enumMembers, namespaceMembers, duplicates, files`), so dshfiles reports
every kind including exports/types, plus `unlisted`, `binaries` and `unresolved`. Measured at dshfiles HEAD:

```
dshfiles raw: files 2, unlisted binaries 1   (everything else 0)
```

maocode, same measurement:

```
node tooling/knip/main.ts
  -> knip: 76 unused files, exports, types and dependencies, all within caps. 1 cap(s) can go down: run with --write.
./node_modules/.bin/knip --reporter json --no-progress --no-exit-code --no-config-hints
  -> dependencies 8, devDependencies 3, exports 48, types 15, catalog 2   (files: 0)
```

`plans/27-unused-code-gate.md` lists 103 findings; ~30 were cleaned since.

### 1.3 Caps: measured counts vs `caps.json`

Tally from the JSON report, grouped by the same key the gate uses (deepest workspace, `…/test` for nested test packages):

| key | cap | count | | key | cap | count |
| --- | --- | --- | --- | --- | --- | --- |
| `. catalog` | 2 | 2 | | `plugins/agent-loop exports` | 10 | 10 |
| `. types` | 2 | 0 | | `plugins/agent-loop types` | 5 | 5 |
| `apps/cli dependencies` | 1 | 1 | | `plugins/agent-loop/test exports` | 3 | 3 |
| `apps/web devDependencies` | 1 | 1 | | `plugins/agent-presets exports` | 1 | 1 |
| `apps/web exports` | 21 | 20 | | `plugins/agent-presets types` | 1 | 1 |
| `apps/web types` | 8 | 7 | | `plugins/agent-runtimes dependencies` | 1 | 1 |
| `deploy dependencies` | 3 | 3 | | `plugins/members devDependencies` | 1 | 1 |
| `docs exports` | 10 | 10 | | `plugins/skills dependencies` | 1 | 1 |
| `packages/conformance devDependencies` | 1 | 1 | | `verification exports` | 3 | 3 |
| `plugins/agent-loop dependencies` | 2 | 2 | | not in caps: `apps/web/test exports` 1, `tooling types` 2 | 0 | lenient |

So the "1 cap can go down" is `. types 2 → 0`: the `DeadLink`/`LinkCheck` types still exist in the report but are filed under
`tooling types` (2), which has no cap, so the drop only happens when those two are deleted. `apps/web exports 21→20` and
`types 8→7` are the two biggest caps left in the repo — both are dead declarations inside `apps/web/src/web/views/*` (`*Model` types,
`ThreadPanelOut`, `applyInbox`, `threadBranchesInitial`, …).

### 1.4 Gaps versus dshfiles

1. **`files` reads as empty but only by convention.** 0 unused files is real, but every path-launched file had to be declared an `entry`
   in `knip.jsonc` (14+ globs: `bench/*/*.ts`, `plugins/*/ui/*.js`, `plugins/*/test/fixtures/*`, `smoke.ts`, `apps/cli/build.ts`,
   `packages/runtime/ui/*.js`, `deploy/alchemy.*.ts`, `apps/web/public/sw.js`, `docs/…`, `poc/*`). A new script nobody imports *or*
   launches is caught (cap 0), a new script something launches is reported *unless* it is added to an entry glob — one blind spot
   dshfiles shares (it enumerates entries per workspace too).
2. **`unresolved` / `binaries` are plumbed but never proven.** Both are in `findings.ts` `itemTypes`, so a finding fails the gate; but
   neither a fixture test nor a run shows them firing. dshfiles allows exactly 8 foreign binaries (`ignoreBinaries: [dsh, jj, knip,
   playwright, ffmpeg, bddgen, vitest, pgrep, openssl]`) and lets a 9th fail; maocode has no `ignoreBinaries` and no test planting an
   unlisted dep, a foreign binary or an unresolvable path. `tooling/knip/test/knip.test.ts` plants only an unused export.
3. **Entry files hide exports (`--include-entry-exports` absent).** Measured:

   ```
   default                 : exports 48, types 15
   --include-entry-exports : exports 767, types 205   (+909)
   ```

   Most of the +909 is legitimate public API (plugin `index.ts`, `packages/host/src/index.ts`, contract modules) that deserves an
   `@public` tag; some is dead. Two proven dead ones sit behind entry status today:
   `apps/web/test/dev-session.ts:13 layout` (knip reports it *even now* because the file is an entry only via a URL-loaded fixture) and
   `plugins/agent-loop/test/harness.ts` `fixtureWait`/`fixtureBig`/`fixtureRecord` (`rg fixtureWait` hits only the harness).
4. **`--production` is never run** (dshfiles neither). Measured on maocode: `files 134, dependencies 45, exports 149, types 24`; the file
   list is test-only modules and build/eval entry points, so it is a "production code only reachable from tests" signal at best.
   Low priority.
5. **Ignore breadth: maocode is the narrower side, not the broader one.** maocode ignores one glob (`tooling/antislop/*/fixtures/**`) and
   `ignoreIssues` for `packages/sdk/src/generated/**` types; dshfiles ignores ~25 vendored/native/fixture paths, each with a written
   reason. Nothing to tighten here; the fail mode is the opposite (an entry missing above).
6. **Duplicate exports:** 0 both sides. Nothing to do.
7. **The 11 dependency findings are one decision, not cleanup** — same conclusion as `plans/27`. Move `@effect/platform-node` from the four
   production manifests into their `<dir>/test/package.json` (agent-runtimes, agent-loop, skills, conformance — the *test* packages import
   it through the parent's `node_modules`); remove `xstate` (agent-loop) and `@effect/sql-sqlite-bun` (apps/cli) if unused; keep
   `deploy`'s three (`deploy/README.md`); decide on `ws`/`@types/ws` in the catalog.
8. **No `knip --fix`** on either side. Keep it: a dead export wants a human edit plus the `--write` cap drop.

### 1.5 Net list for maocode

| # | Gap | Effort |
| --- | --- | --- |
| K1 | Add `--include-entry-exports` to `gate.ts`, triage the +909/+205 into `@public` tags and deletions, record the rest in caps | 1.5 d |
| K2 | Fixture tests that plant an unlisted dependency, a foreign binary and an unresolved import; assert the gate fails and the hint names them | 0.5 d |
| K3 | Clear `plans/27` (delete the listed exports/types, drop the `provider=platform-node` deps into `test/package.json`), then `--write`: `apps/web exports 21→≤6`, `types 8→1` | 1 d |
| K4 | Delete `plugins/agent-loop/test/harness.ts`'s 3 unused fixtures; delete `apps/web/test/dev-session.ts` `layout` | 1 h |
| K5 | Optional non-gating `--production` report in `verification/` | 0.5 d |

---

## 2. Duplication: how measured

1. `npx jscpd@4` **weak mode, min-tokens 250** over `packages plugins apps tooling verification deploy` (fixtures, generated,
   `*.d.ts`, `dist`, `artifacts` ignored; ts/tsx/js/jsx/css/astro): **16 clones, 11 654 tokens, 783 lines (0.24 %)** on 323 781 lines.
   Cross-file only — this mode skips self-clones and reordered code.
2. `npx jscpd@4` **mild mode, min-tokens 70 / min-lines 12**: **164 clones, 40 215 tokens, 3 139 lines (0.96 %)**; **31 820 tokens
   (79 %) test↔test**, 8 395 touch `src`.
3. Targeted `rg` for the shapes asked about: temp homes, runtime boot, scripted models, fake CLIs, Playwright setup, dev-server waits.

Raw reports: `/tmp/dupes/out/jscpd-report.json` (mild), `/tmp/dupes/out250/jscpd-report.json` (weak).

**Headline:** the repo duplicates its test scaffolding, not its production code — 4 production clusters (~2 000 tokens) against five test
shapes (~32 000 tokens): fresh-SQLite recipe ×16, `Invocation` fixtures ×27, node-child runner ×6 + 12 ad-hoc spawns, the CLI
shared-server preamble ×5, and the served-UI Playwright boot ×4. Two production copies are *deliberate ports* (`apps/tui/src/app/markdown.ts`
says "ported from apps/web") and still deserve a shared home.

---

## 3. Clusters

**where** · **size** · **existing helper?** · **verdict** · **effort**

### Production

**P1. Markdown block parser — two copies of `parseBlocks`.**
`apps/tui/src/app/markdown.ts:24` ↔ `apps/web/src/web/markdown.ts:23` · **801 t / 62 l**, identical regex table + `parseBlocks` (only `u`
flags and `export` differ; the parenthetical says "ported from apps/web/src/web/markdown.ts (this repository, MIT)" — the copy is
declared in a comment, i.e. silent for CI). · No shared home; `apps/*` cannot import each other. · **Extract** `parseBlocks` + `Block` to
`packages/docklayout/src/markdown.ts` (dependency-free, already the shell package both UIs draw with); each app keeps its renderer. ·
**2 h.**
**Dormant twin:** `apps/cli/src/scripted.ts` ↔ `apps/web/src/server/scripted.ts` — the same `SerializedTurn` schema, `toTurn`, `ScriptFile`
(`array | {turns}`, "same decoding, usage and spans" in both docblocks), split only by two error types (131 vs 86 lines, flex set drift:
the web copy has no `match` routing and no `toolCalls.id`). · **Extract** `SerializedTurn`/`ScriptFile`/`toTurn` into
`@maocode/models` (it already owns `ScriptedTurn`/`ScriptedStep`, `plugins/models/src/scripted.ts`), each app keeps its error type. ·
**3 h.**

**P2. Bounded subprocess output (`maxOutputBytes = 64 KiB`, "… bytes dropped", decoder reuse).**
`plugins/workspace-jj/src/{git,jj,provision,ignored-files}.ts`, `plugins/checkpoints/src/{git,jj}.ts`, `plugins/watchtower/src/git.ts`,
`plugins/project-checks/src/runner.ts`; a second shape in `plugins/secret-stores/src/run.ts` and `plugins/secret-vaults/src/run.ts` ·
**336 t / 31 l** for the `checkpoints/src/git.ts` ↔ `workspace-jj/src/git.ts` pair alone; the truncated-tail decoder is byte-identical in
8 files. · No helper. · **Extract** `boundedOutput({ maxBytes })` → `{ decode(chunks), capture(stream) }` into `packages/kernel` (or a new
`packages/subprocess`); the two secret plugins also share one `runBackendCommand` (they differ only in the `RunInput` stdin contract). ·
**3 h.**

**P3. PATH probe for a backend binary, written twice with two behaviours.**
`plugins/secret-stores/src/run.ts` `binaryOnPath` (boolean, `:` split) ↔ `plugins/secret-vaults/src/run.ts` `findOnPath` (`Option`, `.exe`,
`;` on Windows) · ~30 l each. · No helper. · **Extract** `findOnPath` (the richer) into `@maocode/secret-stores`; `binaryOnPath` becomes
`Option.isSome` on it. · **1 h.**

**P4. Git/jj adapters, third copy.**
`plugins/checkpoints/src/git.ts:6` ↔ `plugins/workspace-jj/src/git.ts:7` (**336 t/31 l**), `plugins/checkpoints/src/jj.ts:6` ↔
`workspace-jj/src/git.ts:7` (**301 t/25 l**). · Adapters differ in contracts (`CheckpointRepoFailed`+`FileChange` vs `GitCommandFailed`+
`Revision`). · **Leave the adapters**; only the runner is shared (P2). Merging them would couple checkpoints to workspace-jj's contract for
no gain. · **0.**

**P5. Island panels repeat the tab/empty/error skeleton.** `apps/web/src/web/views/islands/{workspaces,processes,health,checkpoints}-component.ts`
(`:81/:133/:143/:90`) · 269–281 t per pair, ≈800 t total. · **Leave** — a props union would be worse than four readable components. · **0.**

**P6. Small src pairs (mild mode).** `apps/cli/src/thread-picker.ts:50` ↔ `apps/web/src/web/format.ts:6` (238 t), `packages/language-host/src/bind.ts:126`
↔ `packages/plugin-host/src/isolation/isolated-plugin.ts:377` (285 t), `plugins/federation/src/threads-mirror.ts:17` ↔ `plugins/threads/src/store.ts:120`
(224 t), `plugins/mcp/src/server.ts:118` ↔ `apps/cli/src/commands/ops.ts:45` (269 t). · **Leave** except the formatter if a third caller appears.
· **1 h if done.**

### Tests

**T1. `A fresh SQLite file per test` — 16 copies of one recipe.**
`plugins/{threads,members,inbox,memory,drafts,spaces,prompt-stash,invites,checkpoints,workspace-jj,triggers?}/test/harness.ts`,
`plugins/runs/test/{activity,leftovers}.test.ts`, `plugins/agent-loop/test/questions.test.ts`, `packages/docklayout/test/harness.ts` ·
16 copies (`rg "A fresh SQLite file per test"`), each 6 lines with only the `.db` name changed. · `@maocode/storage-sqlite` ships
`node({filename})` but not the scoped temp-dir wrapper. · **Extract** `temporaryDatabase(name)` into a new `@maocode/storage-sqlite/test`
(and re-export from the kit in T2). One scoping/pragma change today is 16 edits. · **3 h.**

**T2. `Invocation` fixtures (`alice`/`bob`/`claude`, `correlationId: 'corr-alice'`).**
29 files declare `const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }`;
47 occurrences of the idiom across 29 files. · `@maocode/kernel` exports `localParticipant` but no builders. · **Extract** `human(id, scope?)`,
`agent(id, { onBehalfOf })`, `text(part)` into `@maocode/kernel/test`. · **2 h.**

**T3. Served-UI Playwright boot (temp home + built CLI + `mao serve` + browser).**
`apps/web/test/served-ui.system.test.ts` (11 clones, 3 114 t), `served-ui-insecure.system.test.ts` (4, 1 298 t), `served-frames.system.test.ts`,
`invite.system.test.ts` · identical `spawn` (stdin ignore, stdout/stderr pipe), `buildBundle` (`apps/cli/build.ts --no-binaries`),
`startServe` (drain stderr, wait for the first `http://` line), `open(browser)`. · **A helper exists but does not cover this path:**
`apps/web/test/dev-session.ts` (`openSession`, `platform`, `seeText`, `seeAttached`) boots the *Vite dev* entry and waits for `READY`. ·
**Extract** `apps/web/test/served-server.ts` (`spawn`, `buildBundle`, `startServe`, `open`, `waitForLine`); `dev-session.ts` and the four
tests build on it, `dev-session.ts` stays for the dev path. · **4 h.**

**T4. CLI shared-server / thin-REPL preamble.**
`apps/cli/test/{repl-resume,repl-commands-pty,repl-exit-pty,thin-repl,shared-server-daemon,shared-server-attach}.system.test.ts` ·
`platform = Layer.mergeAll(NodeServices, NodeSocket.layerWebSocketConstructor)`, `decodeServerFile`, `readServer(home)`, `daemonKnobs`
(`MAOCODE_SHARED_SERVER_{IDLE,PROJECT_IDLE,GRACE}_MS`), `eventually(read, message)` — 5 copies, 702/676/570/488 t in weak mode. ·
`apps/cli/test/harness.ts` has `scratch`/`runCliIn`/`startCli` but nothing for the daemon; `pty.ts` already exists and is reused. ·
**Extract** `apps/cli/test/shared-server.ts` (or grow `harness.ts`). · **3 h.**

**T5. Node-child runners: six copies, three shapes; plus `jj` and `invoke`.**
`apps/cli/test/cli.system.test.ts:9` == `narrow-boot.system.test.ts:8` (identical `node()`); `page-cli.system.test.ts:20` and
`tool-context.system.test.ts:83` (same `run`, `killSignal: 'SIGKILL'`); `apps/web/test/team.system.test.ts:23` (`jj`), `islands.system.test.ts`,
`portals.system.test.ts` (`invoke` over `POST /invoke/<id>`); 12 more files spawn a child ad-hoc. · **Extract** `runChild({command, args, cwd,
env, killSignal?})`, `jj(args, cwd)`, `invoke({server, token, operation, input})` into the shared test kit (T2). · **3 h.**

**T6. Browser-safety walker — pasted per browser-pruned entry.**
`packages/transport/test/browser-safe-server.test.ts:27` ↔ `plugins/tools-core/test/fs-plugin.test.ts:127` (**1 919 t / 137 l**) and
`packages/sdk/test/browser-entry.test.ts:42` ↔ same (**1 918 t / 142 l**); `fs-plugin.test.ts` carries 4 285 t across 4 clones. ·
`nodeGlobalsOf`, `specifiersOf`, the `browserSafe`/`nodeOnly` allowlists and the import-graph walk are verbatim (tools-core adds
`@maocode/inbox` to `nodeOnly`). · No helper. · **Extract** `tooling/` or `packages/kernel/test` `assertBrowserSafe({entry, allowed,
nodeOnly})`; each caller passes its allowlist. Largest clone in the repo and the one that will drift silently when a plugin grows a Node
import. · **3 h.**

**T7. Plugin fake-CLI runtime tests.**
`plugins/agent-runtimes/test/{opencode,copilot,vibe,external}.system.test.ts` · 8 clones, `vibe.system.test.ts` 2 760 t; `threadWith`,
`messagesOf`/`partsOf`/`textOf`/`findPart`, `const live = (name, test, timeout)`, `accountIn(profileDir)`. · **A helper exists and is half
used:** `plugins/agent-runtimes/test/harness.ts` exports `scratch`, `session` (fake CLIs) and the 12-value `RuntimeMode` union the tests
re-derive on top of. · **Extract** the message assertions into `harness.ts` and replace the union with a mode list. The fake CLIs themselves
(`test/fixtures/fake-{cli,copilot,opencode,vibe}.mjs`, 125/56/91/83 lines) are **per-CLI on purpose** — leave them. · **4 h.**

**T8. Scripted-model boot in CLI tests.**
10 `apps/cli/test/*.test.ts` write a `turns.json` and export `MAOCODE_SCRIPTED_MODEL` by hand (`run-events`, `runs-inspector`, `acp.system`,
`workspace.system`, `usage`, `doctor`, `repl`, `turn-render`, `cli.system`, `w1`…), each repeating `path.join(root,'turns.json')` +
`writeFileString` + the env entry. · `apps/cli/test/harness.ts` knows `MAOCODE_SCREENSHOTS` but not the scripted model. · **Extract**
`withScript(dirs, turns)` → env fragment into `harness.ts` (three local copies already exist: `repl.test.ts:16`, `acp.system.test.ts:80`, ad hoc). ·
**1 h.**

**T9. Left alone, on purpose.**
`plugins/team/test/{feed,roster}.test.ts` (564 t), `plugins/pr-steward/test` ↔ `plugins/triggers/test/wake` (277 t), `plugins/relay`,
`plugins/runs/test/{driving,sagas}`, self-clones in one file (`serve-approve.test.ts:16/52`, `remote-coverage.test.ts:215/324`,
`agent-mail.test.ts:39/92`), `plugins/plugin-manager/test/manager.test.ts` (7 small clones), `apps/tui/test/screen-*`. Each reads as one
scenario; the shared part is 3–5 setup lines a helper would hide. · **Leave.**

**T10. Dead copies.** `plans/27` names `apps/web/test/dev-session-debug.ts` (a copy of `dev-session.ts`) — **already deleted** (ENOENT);
strike it from the plan. `apps/web/test/dev-session.ts:13 layout` and `plugins/agent-loop/test/harness.ts`
`fixtureWait`/`fixtureBig`/`fixtureRecord` are unused exports knip reports today: **delete**.

---

## 4. Ranked by maintenance pain

| Rank | Cluster | Why it hurts | Effort | Chunk |
| --- | --- | --- | --- | --- |
| 1 | T1 fresh SQLite ×16 | one scoping fix = 16 edits; a copy that forgets scoping leaks temp dirs (see `tooling/test-leaks`) | 3 h | C2 |
| 2 | T6 browser-safe walker ×3 | 1 900 t pasted twice; an allowlist fix lands in one copy | 3 h | C2 |
| 3 | T3 served-UI boot ×4 | ~1 400 t of process plumbing; a port or boot-line change is 4 edits | 4 h | C1 |
| 4 | T5 child runner + `jj` + `invoke` | 6 copies + 12 ad-hoc spawns; `killSignal`/`extendEnv` drift per copy | 3 h | C2 |
| 5 | T2 `Invocation` fixtures ×27 | a `Participant` field means 27 edits | 2 h | C2 |
| 6 | T4 CLI shared-server preamble ×5 | 5 copies of the same daemon knobs and `readServer` | 3 h | C3 |
| 7 | T7 agent-runtimes ×4 | 2 760 t in one file on a half-used harness | 4 h | C3 |
| 8 | P1 markdown (and scripted twin) | a fence/demo fix must land twice, in two apps | 5 h | C4 |
| 9 | P2/P3 bounded output + PATH probe | 8 + 2 copies of a truncation tail and a PATH walk | 4 h | C4 |
| 10 | T8 scripted boot ×10 | 10 copies of a 3-line recipe; low risk, cheap win | 1 h | C3 |
| 11 | P4/P5/P6/T9 | local copies are easier to maintain | — | leave |
| 12 | K1–K5 knip | 48 exports + 15 types hide behind caps; entries mask 909 more | 4 d | C1/C4 |

## 5. Four chunks, disjoint files

**C1 — knip gate tightens.**
`tooling/knip/gate.ts` (`--include-entry-exports`), `tooling/knip/test/knip.test.ts` (plant unlisted dep, foreign binary, unresolved import),
`tooling/knip/README.md`, `knip.jsonc`. Exit: `node tooling/knip/main.ts` green with entry exports on and the three new fixtures failing
without the fix. **2 d.**
Also C1: `apps/web/test/{served-server.ts (new), served-ui.system.test.ts, served-ui-insecure.system.test.ts, served-frames.system.test.ts,
invite.system.test.ts, dev-session.ts}` — the served-UI boot extract (T3). **+4 h.**

**C2 — shared test kit + browser-safety walker.**
New `packages/kernel/test/package.json` + `packages/kernel/test/{database.ts,invocation.ts,child.ts,browser-safe.ts}` (or `tooling/`
for the walker);
`packages/transport/test/browser-safe-server.test.ts`, `packages/sdk/test/browser-entry.test.ts`, `plugins/tools-core/test/fs-plugin.test.ts`;
harnesses T1 converts: `plugins/{threads,members,inbox,memory,drafts,spaces,prompt-stash,invites,checkpoints,workspace-jj}/test/harness.ts`,
`plugins/{runs,triggers,agent-loop}/test/*.test.ts`, `packages/docklayout/test/harness.ts`;
`apps/cli/test/{page-cli,tool-context,cli,narrow-boot}.system.test.ts`, `apps/web/test/{team,islands,portals}.system.test.ts`.
**2.5 d.**

**C3 — CLI shared-server + agent-runtimes kits.**
`apps/cli/test/{harness.ts, shared-server.ts (new), repl-resume, repl-commands-pty, repl-exit-pty, thin-repl, shared-server-daemon,
shared-server-attach}.system.test.ts`, the 10 scripted-model tests (T8) and `apps/cli/test/pty.ts` (reuse, unchanged);
`plugins/agent-runtimes/test/{harness.ts, opencode, copilot, vibe, external}.system.test.ts` (fixtures untouched). **2 d.**

**C4 — production extracts, then caps.**
`packages/docklayout/src/markdown.ts` (new) ← `apps/{tui,web}/src/*/markdown.ts`; `plugins/models/src/scripted.ts` gains
`SerializedTurn`/`ScriptFile`/`toTurn` ← `apps/cli/src/scripted.ts`, `apps/web/src/server/scripted.ts`;
`packages/kernel/src/bounded-output.ts` (new) ← the `plugins/{workspace-jj,checkpoints,watchtower,project-checks}/src/*.ts` runner copies;
`plugins/secret-stores/src/run.ts` ← `plugins/secret-vaults/src/run.ts` (`findOnPath` one way); `plugins/agent-loop/test/harness.ts` (drop 3
unused fixtures), `apps/web/test/dev-session.ts` (`layout`); delete `plans/27-unused-code-gate.md` items once gone and run
`node tooling/knip/main.ts --write`; `tooling/knip/caps.json`. **3 d.**

Order: C1 (knip signal first; its findings tell C4 what to delete), then C2 and C3 in parallel, C4 last with the cap rewrite.
`packages/kernel/test` is C2's deliverable and C4's dependency — land it in C2 even if C3 starts earlier.

## Lead decisions
1. Order accepted: C1 first (K1/K2/K4 landed 2026-11-27), then C2 and C3 in parallel, C4 last with the cap rewrite.

## 6. Progress (audited against the code 2026-11-29, d6-knip-c3c4)

The chunks below all landed on `main` between the audit and this row; every "landed" cell names the file that proves it.

| Chunk | State | What proves it |
| --- | --- | --- |
| C1 knip gate tightens (K1, K2) | Landed | `knip.jsonc` sets `includeEntryExports`; `tooling/knip/gate.ts` passes `--include-entry-exports`; `tooling/knip/test/knip-kinds.test.ts:96` plants an unlisted dependency, a foreign binary and an unresolved import and asserts the gate fails with each. |
| C1 served-UI boot (T3) | Not started | `apps/web/test/served-server.ts` does not exist; `served-ui.system.test.ts`, `served-ui-insecure.system.test.ts`, `served-frames.system.test.ts` and `invite.system.test.ts` still boot their own server. |
| C2 shared test kit | Landed | `packages/kernel/test/package.json` (`@maocode/kernel-test`) exports `database`, `invocation`, `child`, `browser-safe`; imported by `packages/transport/test/browser-safe-server.test.ts:4`, `plugins/agent-loop/test/agent-loop.test.ts:4` and the rest of T1/T2/T5/T6. |
| C3 shared-server kit (T4) | Landed | `apps/cli/test/shared-server.ts` (`platform`, `cli`, `daemonKnobs`, `readServer`, `eventually`) is imported by `repl-resume`, `repl-commands-pty`, `repl-exit-pty`, `thin-repl`, `shared-server-daemon` and `shared-server-attach`. |
| C3 agent-runtimes kit (T7) | Landed | `plugins/agent-runtimes/test/harness.ts` exports `session`, `live`, `threadWith`, `messagesOf`, `partsOf`, `textOf`, `findPart`, `accountIn`; the seven runtime system tests import them. |
| C3 scripted boot (T8) | Half | `withScript` exists in `apps/cli/test/harness.ts:74` and 12 files use it; **22 test files still write `turns.json` and set `MAOCODE_SCRIPTED_MODEL` themselves** (34 files name the variable, 66 occurrences). |
| C4 production extracts (P1, P2, P3) | Landed | `packages/docklayout/src/markdown.ts` (both apps import `parseBlocks`); `plugins/models/src/settings.ts` owns `SerializedTurn`/`ScriptFile`/`toTurn` for both scripted loaders; `packages/kernel/src/bounded-output.ts` is used by `plugins/{checkpoints,workspace-jj,project-checks}`; `plugins/secret-vaults/src/vault-backend.ts:1` takes `findOnPath` from `@maocode/secret-stores`. |
| C4 one secret runner (last P2 copy) | Landed 2026-11-29 | `plugins/secret-vaults/src/run.ts` is gone: `run` in `plugins/secret-stores/src/run.ts` bounds with `boundedOutput` and takes `env`; `plugins/secret-stores/test/run.test.ts` plants a 70 014-byte backend answer. |
| C4 cap rewrite (K3) | Landed 2026-11-29 | `node tooling/knip/main.ts --write` lowered `packages/ui-control exports` 18→10 and `types` 7→5; the gate now reports 720 findings, all within caps, 0 slack. |

**Resume here:** T8 is the only chunk of this plan still open — 22 CLI test files hand-roll the scripted-model boot that
`withScript` (`apps/cli/test/harness.ts:74`) already does, so one change to the `turns.json` shape or to the variable is
22 edits. Convert them, then add the guard the rest of this plan uses: a test that fails when a file under
`apps/cli/test` writes the script itself, with `cli.test.ts`'s missing-file case (`missing-turns.json`) as the one entry
that names why it may. C1's served-UI boot (T3, `apps/web/test/served-server.ts`) is the other open item.
