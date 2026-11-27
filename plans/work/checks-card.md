> Status (2026-11-27): **Landed**. A (structured receipts), B (card), C (browser proof): qnnmnxnr, xmkztsto, otpsvnyn.

# checks-card: per-file results, expected/actual diff, code excerpt, "Ask to fix" (VISION §3.23, plans/17 AD2)

Planner: p-checks-card, 2026-11-26. Base: `main@origin` = `92df3532`. Code read in `agent-p-checks` (main@origin).

## Goal and evidence

1. `plugins/project-checks/src/report.ts` parses Vitest's default text reporter into `TestFailure { file, name, message,
   location }`. Its header says "no diffs or code frames". The diff and the code frame are in the output it reads, and the
   per-file lines (` ❯ src/x.test.ts (4 tests | 1 failed) 33ms`) are skipped. `TestSummary` has no per-file list.
2. `ui/results-card.js` (196 lines) shows one row per check, and each failure as one `<p>`. No action reaches the agent.
3. The CLI channel is the generated `mao checks get <runId>` (`src/plugin.ts:70-81` render). There is no `checks show`:
   `get` is the "show" and must print the same per-file, diff and excerpt data.
4. No plugin UI module posts to a thread today (`grep -rho "api.invoke('[a-z.]*'" plugins/*/ui`). The web composer does
   `messages.send` then `agent.run` (`apps/web/src/web/views/thread-view.ts:224-235`). `agent.run` joins an active turn.
   Module `api.invoke` runs as the page's participant. Grants filter frames only (`packages/docklayout/src/sources.ts:149`).
5. The source to port is dshfiles `plugins/@dshfiles/test-runs/src/vitest-report.ts` (MIT, `failure()` lines 297-337,
   regexes lines 81-95). Its fixture `src/fixtures/vitest-default.txt` (53 lines, Vitest 4.1.11) has one diff and two
   code frames.

**Design decision (no new operation).** The receipt gains bounded, redacted structured fields. "Ask to fix" in the card
composes the text from the receipt and calls the existing `messages.send` + `agent.run`, which members already guards
(`queue` / `steer`, `plugins/members/src/policy.ts:60-62`). A viewer is refused by the existing test
`plugins/members/test/members.test.ts:63`. Quality rule 1 therefore adds no new caller surface. Exposure, guards and
permissions are unchanged (rule 2). The CLI and agents read the same fields through `checks.get`.

## Data (exact)

In `src/contracts.ts` (import `Effect` from `effect`):

```ts
export const maxDiffLines = 40
export const maxExcerptLines = 7
export const maxLineChars = 200
export const maxFileResults = 200
const none = <A>() => Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<A>>([]))  // old receipts decode
export const DiffLine = Schema.Struct({ kind: Schema.Literals(['expected', 'actual', 'context']), text: Schema.String })
export const ExcerptLine = Schema.Struct({ line: Count, text: Schema.String, failing: Schema.Boolean })
export const TestFileResult = Schema.Struct({
  file: Schema.String, status: Schema.Literals(['passed', 'failed', 'skipped']),
  tests: Count, failed: Count, skipped: Count, durationMs: Schema.NullOr(Count),
})
// TestFailure gains: diff: Schema.Array(DiffLine).pipe(none()), excerpt: Schema.Array(ExcerptLine).pipe(none())
// TestSummary gains: byFile: Schema.Array(TestFileResult).pipe(none())
```

If `none()` cannot be typed generically, write `Schema.withDecodingDefaultKey(Effect.succeed([]))` inline three times.
The API is in `~/.references/effect-4.1.0/packages/effect/src/Schema.ts:6027`. Every text field (`message`, diff
`text`, excerpt `text`) passes through `redactText(...).text` from `@maocode/memory/redaction`, which share-links and
sessions already use. Each field is then cut to `maxLineChars` (message keeps its 500). Arrays are cut to their max.

## Chunks

- **Executor 1: chunks A then B**, in order (same test file).
- **Executor 2: chunk C1** in parallel (only `verification/src/scratch/*`). After A and B land, C2 (screenshots) runs.

### Chunk A: parser, receipt, CLI (executor 1)

A1. **Failing test first.** In `plugins/project-checks/test/project-checks.test.ts`, under `describe('test report …')`,
add `const vitestDefault`: copy the dshfiles fixture text verbatim as a `[...].join('\n')` array. Add
`it('reads per-file results, the expected/actual diff and the code excerpt')`. It asserts:
  1. `byFile` deep-equals `[{ file: 'src/cart/pricing.test.ts', status: 'failed', tests: 4, failed: 1, skipped: 1,
     durationMs: 33 }, { file: 'src/cart/sync.test.ts', status: 'failed', tests: 2, failed: 1, skipped: 0,
     durationMs: 533 }]`.
  2. `failures[0].diff` has 7 entries. The first is `{ kind: 'context', text: '{' }`. The second is
     `{ kind: 'expected', text: '  "discount": 420,' }` and the third is `{ kind: 'actual', text: '  "discount": 840,' }`.
  3. `failures[0].excerpt` has 5 lines numbered 7–11. Only line 9 has `failing: true`. Caret lines are dropped.
  4. `failures[1].diff` is `[]`, and `failures[1].excerpt` marks line 3 as failing.
  5. A redaction case: one failure whose message holds `[REDACTED TOKEN FIXTURE]` and whose frame line holds
     `password=hunter22` comes back as `[REDACTED:api-key]` and `password=[REDACTED:secret]`.
  6. A bound case: a 100-line diff keeps 40 lines, and a 500-character frame line keeps 200 characters.
  7. The existing assertion at lines 104-117 is updated with `diff: [], excerpt: []`. Its fixture now prints
     `byFile: [{ file: 'src/math.test.ts', status: 'failed', tests: 2, failed: 1, skipped: 0, durationMs: 4 }]`. The file
     line carries the `|unit|` project label.
  Before: `pnpm exec vitest run plugins/project-checks/test/project-checks.test.ts --run -t "per-file"` fails (`byFile`
  undefined). Keep the output for the report.
A2. Make the contract changes above in `src/contracts.ts`.
A3. Rewrite `src/report.ts` `parse` (keep the class and the export). Add these regexes, ported from dshfiles:
  `fileLine = /^ ([✓❯×↓]) (?:\|[^|]+\| )?(\S+) \((\d+) tests?((?: \| \d+ \w+)*)\)(?: (\d+(?:\.\d+)?)(ms|s))?$/`,
  `frameLine = /^ +(\d+)\| ?(.*)$/`, `caretLine = /^ +\| +\^/`, `diffHeader = /^- Expected/`, and change
  `locationLine` to capture `(\S+?):(\d+):(\d+)`. Add state to `open`: `diff: DiffLine[]`, `diffState:
  'none' | 'header' | 'body' | 'done'`, `excerpt`, `failingLine: number | null`. The rules:
  1. Every `fileLine` (only before the first `FAIL` header) pushes a `byFile` entry. Its `failed`/`skipped` come from
     `tally(group4)`, its `status` is failed if failed > 0, skipped if the mark is `↓`, else passed, and `durationMs` is
     `Math.round(n * (unit === 's' ? 1000 : 1))` or null. Stop at `maxFileResults`.
  2. `diffHeader` sets `diffState = 'header'`. In `header`, the first blank line moves it to `body`. In `body`, a blank
     line or a location line moves it to `done`. Otherwise a `- ` line is expected, `+ ` is actual, the rest is context;
     each text is `line.slice(2)`.
  3. The first location line sets `location` (`file:line:col`, as today) and `failingLine`. Frame lines after it fill
     `excerpt` until `maxExcerptLines`, skipping `caretLine`, with `failing: n === failingLine`. Frames after a second
     location line are ignored.
  4. `close()` redacts and bounds, as in "Data".
  Update the header comment: diffs, code frames and per-file lines are now kept.
A4. In `src/runner.ts:128`, store `output` through `redactText(...).text` too, so the tail the card and the agent read
  carries no credential. Add `"@maocode/memory": "workspace:*"` to `plugins/project-checks/package.json` dependencies,
  then run `pnpm install --offline --frozen-lockfile=false`. Check that `pnpm-lock.yaml` only gains the link line.
A5. Extend the `checks.get` render in `src/plugin.ts:78`. Blocks nest at most four deep.
  ```ts
  { each: 'results', lines: [resultLine,
    { each: 'tests.byFile', lines: ['    {status|map:passed=✓,failed=✗,skipped=↓} {file} ({tests} tests[[ · {failed|unless:0} failed]])[[ {durationMs}ms]]'] },
    { each: 'tests.failures', lines: [
      '    ✗ {file} > {name}: {message|firstLine|head:120}[[ ({location})]]',
      { each: 'diff', lines: ['      {kind|map:expected=-,actual=+,context=·} {text}'] },
      { each: 'excerpt', lines: ['      {failing|map:true=❯,false=·} {line}| {text}'] } ] }] }
  ```
  `map` values containing a space are untested, which is why the plan uses `·`. If the CLI test shows a better form,
  keep it.
A6. CLI proof. In `apps/cli/test/dshfiles-adopt.test.ts:6`, replace `vitestReport` with the dshfiles fixture's first
  failure block, its two file lines and the summary. Keep the existing `run` assertions true: update the `tests x/y`
  text only if the tallies change. After `checks-runs`, add `const runs = yield* mao('checks', 'runs', '--thread', 't1',
  '--json')`, take the first id, then `yield* step('checks-get', 'checks', 'get', id, '--thread', 't1')`. Assert it
  includes `- `, `+ `, `❯ 9|` and `src/cart/pricing.test.ts (4 tests`. Record it as `apps/cli/artifacts/checks-get.txt`
  (refresh with `MAOCODE_SCREENSHOTS=1`, as the file does). If `--json` does not apply to `runs`, read the id from the
  JSON of `checks run --json` instead.
  Check: `pnpm exec vitest run plugins/project-checks apps/cli/test/dshfiles-adopt.test.ts --run` passes.

### Chunk B: the card (executor 1, after A)

B1. **Failing test first.** In the same test file, extend `withChecks` with an optional 3rd argument
`extra: ReadonlyArray<…plugin type…> = []`, appended to the `makeKernel` list. Add an
`it.live('Ask to fix posts the failure with its diff and excerpt to the thread and starts a turn')`:
  1. Pass `threadsPlugin` from `@maocode/threads` (real) plus a fixture `turn-fixture` plugin with `operations:
     [agentRun]` from `@maocode/agent-loop/contracts`. Its `impl` appends `input.threadId` to a `Ref` and returns
     `{ runId: 'r1', started: true, state: 'running' }`. Check `RunState` in `plugins/runs/src/run-schemas.ts` for a valid
     state.
  2. `threadsCreate` gets an id, `checksRun` on that thread uses the `vitestDefault` check, and the card loads through
     the registry as the existing card test does (lines 258-281).
  3. `update(loaded.state, { _tag: 'AskedToFix', checkId: 'test', index: 0 }, input)` returns one command. Running it
     returns `{ _tag: 'Asked', key: 'test:0' }`.
  4. `messagesList` on the thread holds one Text part that includes `src/cart/pricing.test.ts`,
     `applies a coupon only once`, `-   "discount": 420`, `+   "discount": 840`, `9|` and `checks_run`. The `Ref` equals
     `[threadId]`.
  5. A second `AskedToFix` with the same key while `asking` is set returns no command (no double post).
  Before: it fails (unknown message tag / no command). Keep the output.
B2. In `ui/results-card.js`, extend the Schemas. `Failure` gains `diff: Schema.optionalKey(Schema.Array(Schema.Struct({
  kind: Schema.Literals(['expected','actual','context']), text: Schema.String })))` and `excerpt` (`line`, `text`,
  `failing`). The `tests` struct gains `byFile` (optional). Read them with `?? []`.
B3. Messages: `AskedToFix: { checkId, index }`, `Asked: { key }`, `AskFailed: { key, error }`. State gains `asking:
  Schema.NullOr(Schema.String)` and `asked: Schema.Array(Schema.String)`, initially `null` and `[]`. Command
  `ChecksAskToFix` takes args `{ threadId, key, text }` and runs `api.invoke('messages.send', { thread: threadId, parts:
  [{ _tag: 'Text', text }] })`, then `api.invoke('agent.run', { threadId })`. Success maps to `Asked({ key })`. Failure
  maps to `AskFailed` with the same `message`/`hint` text as `settle`. `update`: `AskedToFix` with `asking !== null`
  returns `{ model: state }`. Otherwise it sets `asking = key`, finds the failure in `state.receipt`, and issues the
  command with `fixText(receipt, result, failure)`. `Asked` adds the key to `asked` and clears `asking`. `AskFailed`
  clears `asking` and sets `error`.
B4. `fixText` (pure, in the module) builds these lines:
  `Fix the failing test \`${name}\` in \`${file}\`${location ? ` (${location})` : ''}.`, then `message`, then a ```diff
  block of `- `/`+ `/`  ` lines (only when diff is non-empty), then a fenced excerpt block of `${failing ? '❯' : ' '}
  ${line}| ${text}` lines (only when non-empty), then `Then run checks_run { "checks": ["${checkId}"] } and confirm it
  passes. Receipt ${receipt.id}.`
B5. Open check view (`resultView`):
  1. A `ul` of `byFile` rows: glyph, path, `failed/tests`, duration. Failed rows come first, then the rest in their
     printed order.
  2. Per failure: an `article` with `h.DataAttribute('failure', String(index))`, holding a header (`✗ name`, then `file`
     with its location muted on the next line), the message in a `pre`, the diff in a `pre` with one `div` per line
     (`h.DataAttribute('diff', kind)`, success tone for expected and danger tone for actual, `- `/`+ ` prefix), and the
     excerpt in a `pre` (the failing line bold with a `❯` gutter).
  3. An **Ask to fix** button styled like Run again (44 px). Its label is `Asking…` while `asking === key` and `Sent`
     (disabled) once `asked` includes the key.
  4. The output tail stays last.
  Use tokens only (`var(--mao-color-…)`, as the module does now). There is no helper text, and nothing is fixed wider
  than 100% (`pre` keeps `overflow:auto`, `whiteSpace:'pre'` for diff/excerpt).
B6. README `## UI: the results card` and the "Tests" line: list the new fields, Ask to fix, and the `checks-get`
  artifact. Change the provenance line "diffs and code frames dropped" to "kept, redacted and bounded".
  Check: `pnpm exec vitest run plugins/project-checks --run` passes, and the before-failures of A1 and B1 are recorded.

### Chunk C: browser proof

C1 (executor 2, parallel). The scratch instance only answers with fixed text turns
(`verification/src/scratch/instance.ts:38`), so no `checks_run` tool row can be drawn. Add `up --turns <file.json>`. In
`main.ts` (`up` at :402 and `smoke` at :186), pass `turns: parsed.flags.get('--turns')` to `Scratch.up`. In
`instance.ts`, when it is set, copy that file to `partial.scriptFile` instead of writing `scriptedTurns`, after decoding
it as a JSON array, with an error hint naming the flag. Add it to `usage` and to
`.agents/skills/verify-maocode/SKILL.md` §2. Check: `node verification/src/scratch/main.ts up --turns /nonexistent`
exits non-zero with the hint. A normal `smoke` still passes (run it alone, about 90 s).

C2 (after A+B land; executor 1 or 2):
  1. Write `turns.json` = `[{"toolCalls":[{"id":"c1","name":"checks_run","params":{}}]},{"text":["Checks ran."]}]`.
  2. `up --turns turns.json`, then `export MAOCODE_VERIFY_DIR=…`.
  3. Write the fixture to `<dir>/project/vitest-out.txt`.
  4. Run `$S mao -- plugins enable project-checks` and `$S mao -- config set project-checks.checks
     '[{"id":"test","label":"Unit tests","command":"/bin/sh","args":["-c","cat vitest-out.txt; exit 1"]}]'`.
  5. `$S mao -- threads new "checks card"`, then `$S mao -- -p "run the checks" --thread <id>` (check `mao --help` for
     the thread flag).
  6. `$S shot --name checks-card --expect "Ask to fix" --phone-tap Threads`. The card opens on a click, so if
     `--expect` is not visible, use `--expect "Unit tests"` and add an `open` flag only if `shot` already supports a
     click. Otherwise shoot the collapsed card and also record `page.state`.
  7. Copy the pair to `plugins/project-checks/artifacts/checks-card-{desktop,phone}.png`, link it in the README, and run
     `$S down`.
  If the tool call parks for approval, approve it with `$S mao -- runs list` / `runs approve`. If the card is not drawn
  for the tool row, stop and report it: that is the AD2 gap and needs the timeline slot, not this plan.

## Do NOT touch

`apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`. Also leave
`VISION.md` and `plans/14` (wave6 task 1) and `plans/17` (task 11) alone. The lead flips §3.23 to ✓ and retires AD2 at
integration, with the paths of the test, the artifact and the screenshots. Do not touch `plugins/members` (no guard
change). The feature map row for `checks` gains `apps/cli/artifacts/checks-get.txt` (lead, if `map --check` complains).

## Done criteria (executor runs, pastes the result lines)

1. `pnpm exec vitest run plugins/project-checks --run`: all pass. The new tests are the per-file/diff/excerpt test,
   redaction, bounds and Ask to fix. Their before-failures are quoted.
2. `pnpm exec vitest run apps/cli/test/dshfiles-adopt.test.ts --run`: passes. `apps/cli/artifacts/checks-get.txt` shows
   the diff and the `❯ 9|` line.
3. `node --run typecheck`, `node --run lint` (ratchet: 0 new findings; the knip cap holds since `@maocode/memory` is
   used), `node --run fmt:check`: green.
4. C1: `node verification/src/scratch/main.ts smoke`: exit 0. C2: two PNGs exist and show the diff on desktop and phone
   (390 px, no horizontal page scroll).

## Traps

1. Use `node --run`, not `pnpm run`, after the dependency edit (pnpm 12 `verifyDepsBeforeRun` reinstalls). `node --run x
   -- args` needs the `--`.
2. The default test timeout is 2 s. `it.live` tests spawn `/bin/sh`. Under load, rerun the one file alone before
   blaming the code.
3. The Vitest fixture contains `⎯`, `❯` and `×`. Keep them byte-exact. The parser strips ANSI first (`report.ts:10`).
4. Old receipts in users' SQLite lack the new keys. Without `withDecodingDefaultKey`, `checks.runs` breaks for every
   existing install. Add one test that decodes a stored receipt JSON without `diff`/`excerpt`/`byFile`
   (`Schema.decodeUnknownSync(CheckRun)`).
5. Quality rule 4: no `orElseSucceed` or `catchCause` in the new card or parser code. A failed `messages.send` must
   surface as `AskFailed` with its hint, never as a silent success.
6. No `as` casts in the test. Narrow with `assert` and `Option.getOrThrow`, as the existing card test does.
7. Never `pkill`. `$S down` stops only the scratch process group.
