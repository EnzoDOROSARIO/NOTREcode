> Status (2026-11-27): **Partly landed**. A/B (lazy parsers and V8 young-generation cap), D (budget ledger): yvmykvkv, yovswkzn.

# Plan: rss — why idle memory "used to be fine", trims, justified budget

Base: `main@origin`. Executor workspace: `node tooling/agent-workspace/main.ts rss` → `/Users/astahmer/dev/maocode-threads/agent-rss`.
All numbers: Apple M4, Node 24.11.1, Bun 1.4.2, load average 4–48 (other agents), 2026-11-25. Builds outside the repo.

## 1. Root cause (measured)

1. **The old number measured something else.** 23–31 MB (Bun) / 50–57 MB (Node) come from the retired `poc/startup`
   (`jj file show -r f3d562d2196b poc/startup/README.md`): a toy CLI = kernel + 1 plugin (2 ops), 140–219 KiB bundle,
   metric = **peak RSS of one-shot `threads list` / `ops`**. Its own Limitation 3: "Idle RSS is peak RSS of a one-shot
   command, not a long-running idle process." Today's 139/144 MB is **idle RSS of a long-lived `mao --profile minimal
   repl`** with ~50 built-ins and 230+ ops. Not reproduced at the old revision (needs a pnpm install); the Node floor
   reproduces identically: `node empty.mjs` RSS 42 MB today vs 41–47 MB recorded.
2. **The REPL evaluates 13× more JS**: loader hook (`module.registerHooks`) on `dist/mao.mjs`: `--version` 6 chunks / 553 KiB;
   idle REPL 102 chunks / 2 960 KiB. Heap snapshot at idle: 40 MB live (bytecode 11, strings 9, objects/closures/shapes ~20).
   "minimal" profile changes no plugin set; the REPL boots every capability (`withCliRuntime()` default).
3. **V8 young generation grows to its cap during boot and stays committed while idle**: `v8.getHeapSpaceStatistics()`
   at idle → `new_space` 64 MB committed, 0–22 MB used; old_space 31 MB. `--max-semi-space-size=2` → new_space 4 MB.
4. **macOS RSS is the wrong ruler**: RSS counts mapped binary pages and swings with memory compression (same build,
   5 samples: 62–179 MB). `phys_footprint` (Activity Monitor "Memory") is stable to ±3 MB. Floors: Node RSS 42 / footprint 11;
   Bun RSS 10 / footprint 4.8. Bun-compiled binary (107 MB, embeds all 213 chunks) costs +16 MB footprint at `--version`
   vs `bun dist/mao.mjs` (61–65 vs 45 MB).
5. Not causes: SQLite (one connection, ≤ 2 MB page cache; `--version` never loads `node:sqlite`); Bun `--smol` (no change).

Breakdown, idle REPL Node footprint 144 MB = floor 11 + V8 heap ~107 committed (new 64, old 31, code 3, trusted 5,
large 4) + native ~25 (`vmmap`: Malloc Small 20 MB dirty).

## 2. Trims ranked (measured in a CoW clone with the edits applied; footprint MB, median of 5 at prompt+3 s / +15 s)

| # | Trim | JS at idle | Idle footprint | One-shot peak footprint | Effort |
|---|------|-----------|----------------|-------------------------|--------|
| 1 | Node `--max-semi-space-size=2` (shebang + LKG shim) | — | Node 144–148 → 83–85 | `--version` 48 → 37–39 | 2 lines |
| 2 | Lazy `@effect/ai-anthropic`, `-openai`, `-openai-compat` (import inside `languageModel`) | −367 KiB | with 3+4: Node 144→134–142, +#1 → **73–75**; Bun 101–115 → 97–111 | `threads list` Node 96–98 → 56–57 (with #1) | 3 small diffs |
| 3 | Lazy `parse5` (DuckDuckGo parse + `htmlToMarkdown` on first call) | −155 KiB | ″ | ″ | 1 new file, 3 edits |
| 4 | Lazy `yaml` (only for `.yaml` compositions) | −107 KiB | ″ | ″ | 1 edit |
| 5 | REPL stops enabling `watchtower`/`sessions`/`ai-accounts` | −170 KiB | RSS −7 MB | — | **ASK** (ai-accounts ranks accounts for REPL turns) |
| 6 | Lazy plugin activation (load a built-in's implementation on first invoke) | up to −2.3 MiB | est. ~45–50 (unmeasured) | — | kernel/runtime change, follow-up plan |
| 7 | Bun binary embeds every chunk (+16 MB at `--version`) | — | Bun only | Bun −16 est. | upstream/packaging, later |

`hyperfine -N --runs 15 'node e3/mao.mjs threads list --json'` vs `--max-semi-space-size=2`: wall −1.3 % (noise), memory −13.5 %.
All 56 tests of `plugins/models/test plugins/web-tools/test plugins/compositions/test` passed with trims 2–4 applied.

**Land 1–4.** 5 waits for the user. 6–7 are follow-ups.

## 3. Chunks

One executor (flash-1), sequential: A (trims + regression test) then B (semi-space + bench). Chunk D (docs) goes to the
**lead**, because `switch.md` chunk D also edits `plans/03-harness.md` beside the budget.

### Do NOT touch

Other session: `apps/web/**`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`,
`packages/runtime/src/exposure.ts`, `plugins/agent-loop/src/{context,plugin,queue}.ts`. Other wave-5 tasks:
`plugins/models/src/{config,models-plugin}.ts` + `plugins/models/test/models.test.ts` (agentloop-small C),
`bench/perf-budgets-2026-11-25/thread-switch.ts` (switch C), `plans/03-harness.md`, `plans/14-*`, `plans/17-*` (lead).

## 4. Chunk A — lazy SDKs/parsers + regression test

**A1 (test first).** `apps/cli/test/cli.system.test.ts`, inside the existing `it.live`, right after the XState assertion
(ends at L74 `'the profile chunk loads XState or FetchHttpClient eagerly',\n          )`), insert:

```ts
          // Provider SDKs, the HTML parser and the YAML parser load on first use, never at boot (plans/03-harness.md
          // "Performance budgets"): the chunk holding each marker stays out of the static closure of its caller's chunk.
          const chunksDir = path.join(dist, 'chunks')
          const texts = yield* Effect.forEach(yield* fs.readDirectory(chunksDir), name => Effect.map(fs.readFileString(path.join(chunksDir, name)), text => [name, text] as const), { concurrency: 'unbounded' })
          const holding = (marker: string) => texts.filter(([, text]) => text.includes(marker)).map(([name]) => name)
          const lazyDependencies = [
            { callers: [profile ?? ''], marker: 'anthropic-version', what: '@effect/ai-anthropic' },
            { callers: [profile ?? ''], marker: 'api.openai.com', what: '@effect/ai-openai' },
            { callers: holding('html.duckduckgo.com'), marker: 'eof-in-tag', what: 'parse5 from web.search' },
            { callers: holding('plugins.builtin.web-tools.config.fetch'), marker: 'eof-in-tag', what: 'parse5 from web.fetch' },
            { callers: holding('maocode.composition'), marker: 'YAMLMap', what: 'yaml from compositions' },
          ]
          for (const dependency of lazyDependencies) {
            assert.isNotEmpty(dependency.callers, `no chunk holds the caller of ${dependency.what}; pick a new caller marker`)
            assert.isNotEmpty(holding(dependency.marker), `no chunk holds ${dependency.what}; pick a new marker`)
            const eager = new Set((yield* Effect.forEach(dependency.callers, entry => eagerChunks({ chunks: chunksDir, entry }))).flat())
            assert.deepStrictEqual(holding(dependency.marker).filter(name => eager.has(name)), [], `${dependency.what} loads at boot`)
          }
```

Show the before-failure: `pnpm exec vitest run apps/cli/test/cli.system.test.ts` → FAIL `@effect/ai-anthropic loads at
boot` (expected; verified by `/tmp` script: all 5 pairs fail on main, pass with A2–A4). Run it alone (it builds the
bundle, 120 s timeout; under load rerun alone before concluding).

**A2.** `plugins/models/src/anthropic.ts`: delete L1 `import { AnthropicClient, AnthropicLanguageModel } from '@effect/ai-anthropic'`;
first line inside `languageModel: call => Effect.gen(function* () {` becomes
`const { AnthropicClient, AnthropicLanguageModel } = yield* Effect.promise(() => import('@effect/ai-anthropic'))`.
Same in `openai.ts` (`'@effect/ai-openai'`, `{ OpenAiClient, OpenAiLanguageModel }`) and `openai-compatible.ts`
(`'@effect/ai-openai-compat'`). Check: `grep -rn "from '@effect/ai-\(anthropic\|openai\)" plugins packages apps --include=*.ts | grep -v test` → 0 lines;
`pnpm exec vitest run plugins/models/test` → pass.

**A3.** `plugins/web-tools`:
1. New `src/duckduckgo.ts`: move from `src/providers.ts` the block from `type Element = DefaultTreeAdapterTypes.Element`
   (≈L173) through the end of `parseDuckDuckGo` (≈L215), plus the `parse5` import (L4). Change `parseDuckDuckGo` to
   return `ReadonlyArray<{ readonly title: string; readonly url: string; readonly snippet: string }>` and push
   `{ title: textOf(link), url, snippet: … }` instead of `hit(…)`. It must import nothing from `providers.ts` (no cycle).
2. `src/providers.ts` DDG branch (`return parseDuckDuckGo(html)`, ≈L297) →
   `return (yield* Effect.promise(() => import('./duckduckgo.ts'))).parseDuckDuckGo(html).map(each => hit(each))`.
   Remove the parse5 import and the moved helpers; `grep -n "parse5\|unwrapDuckLink\|descendants" src/providers.ts` → 0.
3. `src/fetcher.ts`: drop `import { htmlToMarkdown } from './html-markdown.ts'`; `formatted` returns an Effect:
   ```ts
   const formatted = (fetched: Fetched, format: FetchFormat) => {
     const type = mediaType(fetched.contentType)
     if (format === 'raw' || !isHtml(type)) return Effect.succeed({ title: null, content: fetched.body })
     return Effect.map(Effect.promise(() => import('./html-markdown.ts')), module =>
       module.htmlToMarkdown({ html: fetched.body, base: fetched.finalUrl, plain: format === 'text' }))
   }
   ```
   and the caller (≈L278) `const view = yield* formatted(loaded.fetched, format)`. If `title` types disagree, type the
   succeed branch with `Extracted` from `./html-markdown.ts` (`import type`).
4. `src/index.ts`: delete `export { htmlToMarkdown } from './html-markdown.ts'` and `export { parseDuckDuckGo } from './providers.ts'`
   (the index is what the built-in imports, so a static re-export keeps parse5 eager; `./markdown` subpath export stays).
   First `grep -rn "htmlToMarkdown\|parseDuckDuckGo" --include=*.ts . | grep -v node_modules` → only web-tools src/test.
Check: `pnpm exec vitest run plugins/web-tools/test` → 17 pass.

**A4.** `plugins/compositions/src/format.ts`: delete L3 `import { parse as parseYaml } from 'yaml'`; in `parseComposition`
before `const raw = …` add `const parseYaml = yaml ? (yield* Effect.promise(() => import('yaml'))).parse : undefined` and
make the `try` body `parseYaml === undefined ? JSON.parse(options.text) : parseYaml(options.text)`.
Check: `pnpm exec vitest run plugins/compositions/test` → pass (covers `policy.yaml`).

**A5.** `pnpm exec vitest run apps/cli/test/cli.system.test.ts` → pass. Measure: build `node apps/cli/build.ts --out-dir
/tmp/rss-exec/dist --no-binaries` and report idle chunk bytes if you can (expected ≈2 290 KiB from 2 960).

## 5. Chunk B — Node young-generation cap + bench

**B1.** `apps/cli/src/main.ts` L1 `#!/usr/bin/env node` → `#!/usr/bin/env -S node --max-semi-space-size=2`. Rolldown keeps
the entry shebang: check `head -1 /tmp/rss-exec/dist/mao.mjs`. Runtime `v8.setFlagsFromString` does NOT work (measured:
new_space stays 32 MB), so the flag must be on the command line.
**B2.** `apps/cli/src/lkg/shim.ts` L48 `exec "$NODE" "$DIR/dist/mao.mjs" "$@"` → `exec "$NODE" --max-semi-space-size=2 "$DIR/dist/mao.mjs" "$@"`.
Check: `pnpm exec vitest run apps/cli/test/lkg.test.ts` (fix a shim text expectation if one exists).
**B3.** Test: in `cli.system.test.ts` after A1 add
`assert.strictEqual((yield* fs.readFileString(path.join(dist, 'mao.mjs'))).split('\n')[0], '#!/usr/bin/env -S node --max-semi-space-size=2', 'the bundle caps the V8 young generation (plans/03-harness.md Performance budgets)')`.
Before B1 it fails; after, passes.
**B4.** `bench/perf-budgets-2026-11-25/rss.ts`:
1. Node variant command → `[node, '--max-semi-space-size=2', bundle]` (what the shebang/shim run); keep a second
   `'node bundle (default flags)'` variant `[node, bundle]` for comparison.
2. One-shot: also parse `/(\d+)\s+peak memory footprint/u` from the same `time -l` report; record `footprintMb` stats.
   Add a second one-shot command `threads list --json` (loop over `['--version']`, `['threads', 'list', '--json']`).
3. Idle: after the prompt, `yield* Effect.sleep('3 seconds')` (boot work continues after the prompt; RSS grew 1 s→10 s),
   then read `ps -o rss=` and `footprint -p <pid>`; parse `/phys_footprint:\s+([\d.]+)\s+(KB|MB)/u` to MB.
4. Fix the header comment (it says "sampled 2 s after spawn"; document: prompt + 3 s, RSS and phys_footprint, why
   footprint is the budget metric on macOS). Print `PASS`/`FAIL` per variant against the D1 targets.
Check: `node bench/perf-budgets-2026-11-25/rss.ts 3` (needs the dist from `node apps/cli/build.ts --out-dir
/tmp/mao-perf-budgets-2026-11-25/dist`; Bun binary built when bun is on PATH) → JSON lines with `footprintMb`, all PASS.

## 6. Chunk D (lead) — docs, after A+B land and B4 numbers are in

**D1.** `plans/03-harness.md` budget table row `| Minimal profile idle RSS  | < 50 MB  |` → two rows:
`| Minimal profile idle memory (phys_footprint, REPL prompt + 3 s) | Node < 80 MB, Bun binary < 115 MB |` and
`| One-shot peak memory (peak footprint, --version / threads list) | Node < 45 / 65 MB, Bun < 70 / 90 MB |`
(measured 73–75 / 97–111; 37–39 / 56–57; 61–65 / 79–81: ~7–15 % headroom). Below the "Measured" paragraph add the
breakdown from §1 (old metric vs new, floors, V8 young gen, 2.96 → 2.29 MiB loaded, RSS vs footprint) and that RSS stays
reported by `rss.ts` but is not the gate on macOS. The status stays `DECIDED`; the user asked for a justified bump.
**D2.** `apps/cli/README.md` "What a command loads" (≈L539): add the idle REPL bytes before/after and the shebang flag.
**D3.** `plans/17-verification-debt.md`: lazy plugin activation (#6) and Bun embedded-chunks cost (#7) as open items.

## 7. Done criteria (executor, in `agent-rss`)

1. `pnpm exec vitest run apps/cli/test/cli.system.test.ts` → 1 file passed (rerun alone if it times out under load).
2. `pnpm exec vitest run plugins/models/test plugins/web-tools/test plugins/compositions/test apps/cli/test/lkg.test.ts` → 0 failed.
3. `node --run typecheck` → 0 errors; `node --run lint` → passes (knip: no new unused export; workspace cycles: none —
   `duckduckgo.ts` must not import `providers.ts`); `node --run fmt:check` → clean (run `node --run fmt` first).
4. `head -1 <dist>/mao.mjs` → `#!/usr/bin/env -S node --max-semi-space-size=2`.
5. `node bench/perf-budgets-2026-11-25/rss.ts 3` → paste JSON lines + `uptime` in the report.

## 8. Traps

1. `node --run <script>`, not `pnpm run` (pnpm 12 reinstalls on `verifyDepsBeforeRun`). Args only after `--`.
2. Default test timeout 2 s; the system test sets 120 s — keep it; under load rerun alone.
3. macOS RSS is noisy (62–179 MB for one build); compare footprint, median of ≥ 3, and state the load average.
4. `apps/cli/build.ts` without `--no-binaries` also compiles the Bun binary (~1 s); `rss.ts` needs it.
5. Rolldown may warn `INEFFECTIVE_DYNAMIC_IMPORT` if a lazily imported module is still imported statically elsewhere:
   treat that warning for `@effect/ai-*`, `parse5`, `yaml`, `html-markdown.ts`, `duckduckgo.ts` as a failure.
6. No `node:*` imports anywhere (oxlint + `packages/transport/test/no-node-imports.test.ts`); dynamic `import()` of
   npm packages is fine (existing pattern: `fetchClient` in `apps/cli/src/profile.ts:89`).
7. `/tmp/rss-p` holds my scratch (builds, CoW repo clone with the trims, tools/hook.mjs, tools/closure.py, tools/careful.sh);
   reuse for comparison, never commit it.
