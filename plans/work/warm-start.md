> Status (2026-11-27): **Partly landed**. A/B (avoid the full manifest and build only the selected command branch): snozlvzw, utxxpuwm; `--help` follow-up nvwvqntt.

# Plan: warm-start — `mao --version` under 50 ms again, and a cheaper `mao <command>` parse

Base `main@origin` = `06418eb4`. Executors: `node tooling/agent-workspace/main.ts <name>` → `/Users/astahmer/dev/maocode-threads/agent-<name>`,
then `jj new main@origin` + `pnpm install --offline --frozen-lockfile` inside it. Read AGENTS.md + PRINCIPLES.md. `node --run <script>`
(arguments after `--`), never `pnpm run`. Default test timeout 2 s. Planner prototype lived in `agent-p-warm` (removed; nothing committed).

## 1. Root cause and evidence (Apple M4, Node 24.11.1, Bun 1.4.2, 2026-11-26 06:43–06:58, load 17→39: other agents)

Wall time was unusable at this load (same binary: 100–1166 ms). The metric below is **retired instructions** (hyperfine
`instructions`, median of 10, `--warmup 3`), which barely moves with load; wall estimates use yesterday's calibration
(load 11: 683 M ↔ 72.8 ms Node, 391 M ↔ 48.4 ms Bun).

**Reconciliation (46–72 ms vs 127 ms).** Same command (`mao --version`), same flags, same bundle shape. The difference is
**whether the per-project manifest `<home>/cache/cli-commands/<hash>.json` (289 ops, 300 KB) exists**. `measure.ts`
runs `--version` *before* `threads list`, and on a fresh `/tmp/.../work` nothing has written the manifest yet, so the
2026-11-25 budget row measured an empty generated table. Every later run (and every real user after one `--help`) has it:

| `mao --version` (dist of main) | Node bundle + compile cache | Bun binary |
|---|---|---|
| manifest absent (what plans/03 measured) | 691 M instr | 397 M |
| manifest present (real use) | 1 254 M (+81 %) | 1 047 M (+164 %) |

Why the manifest costs a `--version`: `runCli` (`apps/cli/src/cli.ts:2131-2133`) always runs `generatedFor.args(args)`
→ reads + Schema-decodes all 289 ops, `exposedPlan.commands` plans 245 generated commands, `makeCli` builds the whole
tree with them; plus `cliTree.handWritten = makeCli(none)` (cli.ts:2063) builds a second full tree **at module load**.
`threads list` is a **generated** command (`threads.list` exposure, not in `command-table.ts`), so it always needs the
current manifest; then `withCliRuntime` boots the core runtime: 111 chunks / 2.56 MiB of JS vs 6 chunks / 565 KiB for
`--version` (module load hook). Its CPU profile: module load+evaluate ≈ 50 %, `makeCli` ≈ 8 %, `planCommands` ≈ 3 %.

**Prototype (cumulative, same machine/session, instructions):**

| Variant | `--version` Node | `--version` Bun | `threads list` Node | `threads list` Bun |
|---|---|---|---|---|
| main | 1 254 M | 1 047 M | 2 565 M | 1 767 M |
| A: no manifest/plan for hand-written argv + lazy `cliTree.handWritten` | 620 M | 354 M | 2 515 M | 1 632 M |
| B: + build only the argv's top-level subtree | 624 M | 358 M | 2 237 M (−13 %) | 1 386 M (−22 %) |
| C: + `--version` fast path in `main.ts` (no chunk loaded) | **281 M** | **192 M** | = B | = B |
| floor: `console.log` script | 312 M (`node`) | 104 M (`bun x.mjs`) | | |

Estimated warm wall at load ~11: `--version` Node ≈ 30–35 ms, Bun ≈ 25 ms (budget < 50 ms) — **Unverified until a
quiet-machine run (Done §5)**. Output parity: 13 argv samples (`--help`, `threads --help`, `threads list [--json]`,
`threads bogus`, `op --help`, `config --help`, …) byte-identical between main and C, except one bug the prototype
had: `mao "hello there" --help` lost the SUBCOMMANDS list (subtree built for a prompt word) — step B3 rule fixes it.
`NODE_COMPILE_CACHE` changes nothing measurable (1 254 vs 1 261 M; yesterday 683 vs 684 M).

Not addressed here: the remaining `threads list` cost is the core runtime boot (`.tmp/plans/lazy-plugins.md` measured
lazy built-ins for memory: verdict NO). Plan cache per group (step D) is the last parse-side lever.

## 2. Chunks and owners (independent files except where noted; land in order A → B → D; C any time)

| Chunk | Executor | Files |
|---|---|---|
| A skip manifest + lazy handWritten | Flash | `apps/cli/src/exposed/load.ts`, `apps/cli/src/cli.ts` (L2063 only), `apps/cli/test/generated.test.ts` |
| B subtree build | Opus | `apps/cli/src/cli.ts` (`makeCli`, `runCli`), `apps/cli/src/exposed/commands.ts` (`topLevelGenerated`), new `apps/cli/test/subtree.test.ts` |
| C `--version` fast path | Flash | `apps/cli/src/main.ts`, new `apps/cli/src/version.ts`, `apps/cli/src/cli.ts` (L12 only), `apps/cli/src/lkg/gate.ts` (doc comment L65), `apps/cli/test/cli.system.test.ts` |
| D plan only the argv's group | Opus | `apps/cli/src/exposed/plan.ts` (`planAll`), `apps/cli/src/exposed/load.ts`, `apps/cli/test/generated.test.ts` |
| E bench honesty | Flash | `bench/perf-budgets-2026-11-25/measure.ts`, `apps/cli/bench/generated-table.ts` |

Do NOT touch: apps/web/src/web/{main,errors,thread-panel}.ts, apps/web/src/web/views/thread-view.ts, apps/web/src/dev.ts,
plugins/webmcp/src/driver.ts, plans/*, VISION.md, `.agents/skills/real-model-ui-qa`, `apps/cli/src/command-table.ts`,
`apps/cli/src/runtime.ts`, `apps/cli/src/exposed/manifest.ts` (format/key unchanged), `plugins/mcp/**`. `main.ts` is also
in `cli-ops` and `thin-client` plans and `makeCli`'s list gains commands from `help-link`/`cli-ops`: the lead rebases.

Bench helper for every chunk (before = a build of main, after = your build; same hyperfine call, so same load):
```bash
node apps/cli/build.ts --out-dir /tmp/ws-<name>/after      # before: same in a main@origin checkout → /tmp/ws-<name>/before
H=/tmp/ws-<name>/home; P=/tmp/ws-<name>/project; mkdir -p $H $P; cd $P
MAOCODE_HOME=$H node /tmp/ws-<name>/after/mao.mjs threads new bench; MAOCODE_HOME=$H node /tmp/ws-<name>/after/mao.mjs --help >/dev/null  # writes the manifest
MAOCODE_HOME=$H NODE_NO_WARNINGS=1 hyperfine -N --warmup 3 --runs 10 --export-json /tmp/ws-<name>/hf.json \
  "node /tmp/ws-<name>/before/mao.mjs <args>" "node /tmp/ws-<name>/after/mao.mjs <args>" \
  "/tmp/ws-<name>/before/mao-bun-bytecode <args>" "/tmp/ws-<name>/after/mao-bun-bytecode <args>"
```
Report median `instructions` (÷1e6) and median wall per command plus `uptime` before/after. Both builds share one
manifest file whose key includes the build: run `--help` with a build right before measuring it, or the first
`threads list` of the other build boots a runtime to rewrite it (hyperfine's warmup absorbs it; never `--warmup 0`).

## 3. Steps

### Chunk A — hand-written argv never reads the manifest (Flash)

A1. `apps/cli/src/exposed/load.ts:59` — `generatedFor.args`: when `needsCurrent(args)` is false and `args[0] !== '__complete'`,
return `Effect.succeed({ commands: [] })` instead of `load(false)` (comment why: a hand-written command never reaches a
generated one, `needsCurrent` doc L26-31). `__complete` keeps `load(false)` (argument completion reads `idLists`).
```ts
args: (args: ReadonlyArray<string>) =>
  needsCurrent(args) ? load(true) : args[0] === '__complete' ? load(false) : Effect.succeed(generatedCommands.none),
```
(import `generatedCommands` from `./commands.ts`; it already exports `none`.)
A2. Test first, in `apps/cli/test/generated.test.ts` next to L268: `it.effect('a hand-written command reads no manifest')`:
temp home (`fs.makeTempDirectoryScoped`) + `MAOCODE_HOME`/`MAOCODE_PROJECT` through `ConfigProvider.fromEnv`, write a
manifest with `exposedManifest.write`-compatible content — simplest: call `exposedPlan`-free path: write the JSON
`{format:5,key:'x',generation:'g',operations:[<one exposed('notes.add',…) object>]}` to the file `locate` resolves
(read `manifest.ts:53-71` for the path; reuse the `exposed()` helper at the top of the test file). Assert
`generatedFor.args(['threads','show','x'])` yields `commands.length === 0` and `generatedFor.args(['notes','add'])`
yields 1. Show it failing on main (`pnpm exec vitest run apps/cli/test/generated.test.ts -t 'reads no manifest'` →
`expected 1 to equal 0`), then apply A1.
A3. `apps/cli/src/cli.ts:2063` — make `handWritten` lazy so importing `cli.ts` builds no tree:
`export const cliTree = { make: makeCli, handWritten: () => makeCli(generatedCommands.none) }` and update the two users
(`apps/cli/test/contract.test.ts:28` → `cliTree.handWritten()`; grep `cliTree.handWritten` for any other).
Check: `pnpm exec vitest run apps/cli/test/generated.test.ts apps/cli/test/contract.test.ts apps/cli/test/completions.test.ts` → all pass.
A4. Bench `--version` and `status --help` before/after (expect ≈ −50 % instructions on Node, −65 % on Bun for `--version`).

### Chunk B — build only the top-level subtree argv names (Opus; after A)

B1. Read `node_modules/effect/dist/cli/Command.js:471` (`withSubcommands`) and `internal/parser.js:560-590`: the root
`mao` takes a `prompt` argument, so an unknown first word is a **prompt**, not an `UnknownSubcommand`. Hence the rule.
B2. `cli.ts` `makeCli` (L2000-2060): turn the `handWritten` array into
`ReadonlyArray<readonly [name: string, build: () => Command.Command.Any]>` (`['status', () => generatedCommands.attach(generated, status)]`, …,
same order) and add `only?: string`: build only entries whose name equals `only`; `taken` = every builder name (not the
built ones); `onlyGenerated` = `[]` when `only` is a hand-written name, else `topLevel(generated, taken)` filtered to
`only`. Without `only`, behaviour is today's. Keep the help order (array order) unchanged.
B3. Pure selector, exported for tests from `cli.ts` inside `cliTree`: `cliTree.rootWord(args, generated)`: skip leading
`--json --quiet -q --no-color` (the boolean settings `load.ts:9` lists; reuse that set by exporting it from `load.ts`),
take the next arg; return it only if it is a builder name, `'op'` (→ `'ops'`, the alias at cli.ts:102), or the first
segment of a generated command path/alias; otherwise `undefined` (flags with values, prompts, `__complete`, nothing).
B4. `runCli` L2133: `const command = makeCli(generated, cliTree.rootWord(args, generated))`; `__complete` stays full.
B5. In `exposed/commands.ts` `topLevelGenerated` add an optional `only` so `placedAt` builds just that name (filter
`names` before mapping; do not build then filter).
B6. New `apps/cli/test/subtree.test.ts` (pure, in-process, fixture = the `operations` list style of generated.test.ts
plus one generated-only group `backlog.list`, one alias under another group, one third-party `acme.x`):
  1. `rootWord`: `['threads','list']`→`threads`; `['--json','threads']`→`threads`; `['op','run']`→`ops`;
     `['backlog']`→`backlog`; `['hello there','--help']`, `['--model','x','threads']`, `['-p','hi']`, `[]`,
     `['__complete','--','th']` → `undefined`. Fails before B3 (no export).
  2. Help parity: for every path P in the full tree (walk `CommandSpec.resolve` recursively from `['mao']`), the help
     text of `[...P, '--help']` rendered through `Command.runWith(tree, { version })` with a capturing
     `CliOutput.layerPresenter` (copy `presenterFor`, cli.ts:2107) is identical for `makeCli(g)` and
     `makeCli(g, P[0])`; plus `['hello there','--help']` and `['--help']` through `runCli` equal the full tree's.
  3. `cliTree.make(g,'threads')` resolves exactly one root subcommand; builder names equal the built names of
     `cliTree.handWritten()` (pins the name list when someone adds a command).
B7. Checks: `pnpm exec vitest run apps/cli/test/subtree.test.ts apps/cli/test/generated.test.ts apps/cli/test/contract.test.ts apps/cli/test/completions.test.ts apps/cli/test/cli.test.ts` → pass.
Bench `threads list`, `threads --help`, `--help` (expect −13 %/−22 % on `threads list`, `--help` unchanged ±2 %).

### Chunk C — `--version` loads no chunk (Flash; independent)

C1. New `apps/cli/src/version.ts`: `export const version = '0.0.1'`. `cli.ts:12` becomes `import { version } from './version.ts'`
(keep using it at L2141; drop the `export` from cli.ts if no importer remains — grep `version } from` first).
C2. `apps/cli/src/main.ts` L16: before the dynamic import, answer exactly `['--version']` (nothing else; `--json --version`
keeps the full path) — `globalThis.process?.argv` works on Node and Bun; no `node:*` import:
```ts
import { version } from './version.ts'
const args = globalThis.process?.argv.slice(2) ?? []
if (args.length === 1 && args[0] === '--version') console.log(`mao ${version}`)
else import('./start.ts').then(module => module.start({ onBootFailure: bootFailed }), bootFailed)
```
Update the file's doc comment (L2-6): the entry imports only `version.ts` eagerly, why.
C3. Test (cross-process, so in `apps/cli/test/cli.system.test.ts`, inside the existing bundle test after the build, no
new build): copy `dist/mao.mjs` alone into an empty temp dir (no `chunks/`), run `node <copy> --version` → exit 0, stdout
`mao 0.0.1\n`. Before C2 it exits non-zero (`Cannot find module …/chunks/start-*.mjs`, then the boot-failure hint):
run it on main first and paste that output in the report. Also assert `eagerChunks({ entry: 'mao.mjs' })` is `[]`
(rolldown must inline `version.ts`; if it emits a chunk, the copy test fails — then mark `version.ts` inline by keeping
it import-free).
C4. `apps/cli/src/lkg/gate.ts:65` doc: `boots` now proves only the entry file and version; `ops --json` (check 2) is the
first check that loads the CLI chunks. No logic change. `apps/cli/src/commands/upgrade.ts:97` keeps reading the version.
C5. Checks: `pnpm exec vitest run apps/cli/test/cli.system.test.ts` (builds; set nothing, it has its own timeout) and
`pnpm exec vitest run apps/cli/test/lkg.test.ts apps/cli/test/build-targets.system.test.ts` → pass. Bench `--version`
(expect ≈ 281 M Node / 192 M Bun).

### Chunk D — plan only the argv's group (Opus; after B)

D1. `exposed/plan.ts` `planAll` (L184-266): add `group?: string`. Compute `exposed` (all ids, used by `listFor` for
cross-group completion lists) and `builtInRoots` from **all** operations exactly as now; filter `candidates` to those whose
primary path or any alias path starts with `group`. Clash rules 1–4 are per-path, so the kept commands under `group`
are identical. `planCommands`/`droppedCommands` pass it through.
D2. `load.ts` `load(current, group?)` → `exposedPlan.commands({ operations, group })`; `generatedFor.args` passes
`cliTree.rootWord`'s result (move `rootWord` to `load.ts` if that avoids a cycle `load.ts → cli.ts`; `lint:cycles` decides).
`--help` at the root, `__complete` and `generatedFor.current` keep the full plan.
D3. Test first in `generated.test.ts`: for every first segment `w` of the fixture's paths/aliases,
`exposedPlan.commands({ operations, group: w })` deep-equals `exposedPlan.commands({ operations })` filtered to commands
with a path or alias under `w` (including `idLists`). Fails before D1 (the option is ignored → extra commands).
D4. Bench `threads list` and `threads --help`. Keep D only if `threads list` drops ≥ 2 % instructions on both runtimes;
otherwise revert D1–D2 and report the numbers (prototype first-call: plan all 13–46 ms vs one group 0.6–15 ms, sources, load 35).

### Chunk E — the bench measures what users run (Flash; independent)

E1. `bench/perf-budgets-2026-11-25/measure.ts` L119-128: after `threads new bench`, run `mao --help` once with the node
bundle (writes the manifest) and add `manifest: 'present'` to every `record` of the `cli` entries. Add a third command, `['status', '--help']`
(hand-written, no runtime), to the list at L214.
E2. `apps/cli/bench/generated-table.ts`: add a sample `tree build, one group (threads)` → `cliTree.make(generated, 'threads')`
(after B) and print the first-call time separately from the median (a one-shot CLI pays the first call).
E3. Check: `node bench/perf-budgets-2026-11-25/measure.ts --only cli --runs 10 --dist /tmp/ws-<name>/after` prints 9
`mao …` lines with `manifest` present. Do not commit `results/measurements.jsonl` changes unless the lead asks.

## 4. Traps

1. Wall time at load > 15 is noise (same binary 100–1166 ms). Compare instructions; run before/after in **one** hyperfine call.
2. `threads list` is generated: it is not in `command-table.ts`, so `needsCurrent` is true for it.
3. The manifest key includes the build's start chunk: switching builds makes the next generated command boot a runtime once.
4. A prompt word must get the full tree (`mao "fix it" --help` lists SUBCOMMANDS); only known top-level names get a subtree.
5. `withHandler` before `withSubcommands` (cli.ts:2053 comment): keep that order when restructuring `makeCli`.
6. Rolldown chunk names are `[name]-[hash]`; the big shared chunk is called `NodeServices-*` but holds Effect core.
7. 2 s test timeout: B6's help walk renders ~300 helps; keep the fixture small or set a timeout with a `// reason`.
8. `node --run`, not `pnpm run`; a timeout under load: rerun the file alone first.

## 5. Done (each executor, own workspace)

1. `pnpm exec vitest run apps/cli/test/generated.test.ts apps/cli/test/contract.test.ts apps/cli/test/completions.test.ts apps/cli/test/cli.test.ts apps/cli/test/subtree.test.ts` → all pass (subtree only after B).
2. C: `pnpm exec vitest run apps/cli/test/cli.system.test.ts apps/cli/test/lkg.test.ts` → pass.
3. `node --run typecheck` → 0 errors in your files; `pnpm exec oxlint <files>` → 0 errors; `pnpm exec oxfmt <files>`;
   `node --run lint:cycles` → no new cycle.
4. Report the §2 bench table (instructions + wall + `uptime`) for your commands, before/after.
5. Lead, after A+B+C land: one quiet run (`uptime` load < 8) of `measure.ts --only cli --runs 10` to replace the plans/03
   "Warm CLI start" row, saying the manifest is present. Budget met if `--version` Bun and Node medians < 50 ms.
