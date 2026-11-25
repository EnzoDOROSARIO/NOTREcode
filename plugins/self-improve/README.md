# @maocode/self-improve

The harness watching itself. Collectors record **friction** as it happens (failed and slow calls, rejected approvals, retried runs, human corrections) into this plugin's own SQLite tables; `improve.review` turns recurring signals into **proposals** a human reviews; nothing touches a file without `improve.apply` and `confirm: true`. The human+agent procedure around it is the [`self-improve` skill](../../.agents/skills/self-improve/SKILL.md).

## Operations

| Operation           | Kind     | What it does                                                                                                                             |
| ------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `improve.signals`   | query    | Events grouped by key, most hits first; `recurring: true` keeps keys seen in ≥3 threads or ≥10 times. Samples are untrusted text.        |
| `improve.record`    | mutation | Record one friction event by hand or from another plugin (`kind: 'reported'`).                                                           |
| `improve.review`    | mutation | Recurring signals → proposals. Deterministic rules always; the review model only when `review.enabled` (off by default, spends money).   |
| `improve.proposals` | query    | Open proposals, or every status with `status: "all"`.                                                                                    |
| `improve.apply`     | mutation | `confirm: true` (no default). A patch goes through `fs.applyPatch` (approval guards apply); no patch marks the proposal `accepted` work. |
| `improve.dismiss`   | mutation | Dismiss with a reason. The key is proposed again only after `recurring.hits` new events: no new evidence, no new attempt.                |

All six are marked exposed (`tools.exposed`, `improve.apply` as destructive) when the MCP plugin is loaded, so agents, MCP callers, `mao` and the palette reach them from one declaration.

## Collectors

| Collector     | Signal key                                                                      | Mechanism                                                                                                             |
| ------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `failures`    | `failure:<operation>:<error tag>`                                               | `contributeEach` `around` (band `outermost`) on every mutation (queries with `collectors.queries`) except `improve.*` |
| `slow`        | `slow:<operation>`                                                              | the same wrapper; a success slower than `slowMs` (default 30 s, kernel `Clock`, so `TestClock` drives it)             |
| `runs`        | `approval-rejected:runs.reject:<run kind>`, `run-retried:runs.retry:<run kind>` | `around` on `runs.reject` / `runs.retry`, only when the runs plugin is loaded                                         |
| `corrections` | `correction:messages.send:<theme>`                                              | `around` on `messages.send`: a human message right after an agent's, lexical themes on its first 400 chars            |

Collectors are synchronous `around` taps, not `observe`: observers run detached and never see admit denials, so tests could not wait on them without polling. A recording failure is logged and never fails the call. Control-flow errors (`ignoreErrors`, default `RunSuspended`) are not friction. Operations another plugin owns are bound with `contributeEach` by id, so a missing runs/threads/MCP plugin skips the collector instead of rejecting the generation.

## Built-in, on by default

`packages/runtime` registers it as the built-in `self-improve` (`mao plugins enable|disable self-improve`, `plugins.builtin.self-improve.config`): recording is on, the model review stays off. The config Schema lives in `src/settings.ts`, which imports `effect` only, so the built-in table never evaluates the plugin; the plugin itself is imported in `load`, and its tables are migrated on the first event or `improve.*` call, not at boot. Dogfooding F4 ([plans/21-dogfood.md](../../plans/21-dogfood.md)).

Measured with both it and `agent-plan` on by default (bundle, `hyperfine -N --runs 30`, instructions median because the machine ran at load 30–50, Apple M4): `mao --version` 1163 M → 1162 M instructions, `mao ops` 1806 M → 1818 M (other work landed between the two builds), and a runtime boot (`mao threads list`) 2505 M with both off against 2526 M with both on (+0.8 %).

## Configuration

`SelfImproveOptions` (decoded in `setup`; a change needs a plugin reload): `collectors.{failures,slow,runs,corrections}` (all on), `collectors.queries` (off: a failing query is mostly a probe such as `workspaces.get WorkspaceNotFound`, and unwrapped queries keep the kernel's direct path), `slowMs` (30 000), `maxEvents` (5 000, oldest dropped), `recurring.{threads,hits}` (2, 3: at 3 and 10 one person's session never proposed anything), `ignoreErrors` (`['RunSuspended']`), `review.{enabled,model,maxOutputTokens,maxSignals}` (off; `deepseek/deepseek-chat`, 1 200, 10). A tagged error without a `message` is sampled by its fields (`WorkspaceNotFound: thread=…`), and `improve.review` with nothing recurring says so in `warnings`.

## Safety

1. Excerpts are one line, ≤240 characters, redacted for credential shapes (`sk-…`, `AKIA…`, JWTs, `Bearer …`, `token: …`).
2. The review model sees signal keys, counts and samples only; its answer is decoded once with Effect Schema, keys it was not given are dropped with a warning, and a patch touching anything but `AGENTS.md`, `.agents/skills/**` or `docs/**` is dropped. Code changes stay human-written proposals.
3. `improve.apply` writes into the working copy only: `jj diff` shows it, `jj restore <paths>` reverses it (the resolution says which paths).

## Cost

Loaded, every mutation gains one `around` wrapper (two clock reads); queries stay on the direct path unless `collectors.queries`. Nothing is written unless a call fails or is slow. Not loaded, nothing.

## Provenance

The correction themes, credential patterns and error signature are adapted from the user's dshfiles repository (`scripts/self-improve-mine.ts`, same author, no LICENSE file). The ledger discipline (one open entry per key, re-open only on new evidence, verdicts over percentages) follows dshfiles' `.agents/skills/self-improve`. Capturing per turn instead of mining logs later follows [joelclaw, "The memory system that watches itself"](https://joelclaw.com/memory-that-watches-itself).

## Not built

1. Admit denials (`OperationDenied`, `ApprovalRequired`) never reach `around`/`observe` contributions; only the `DecisionLog` sees them. Recorded as a kernel finding in [plans/14-gap-audit.md](../../plans/14-gap-audit.md).
2. Streaming operations (`models.invoke`, `agent.events`) are not timed; a failed model call is visible through `usage.report`, not here.
3. No web view yet; the palette reaches the operations through exposure. `improve.signals`, `improve.review` and `improve.proposals` have render specs, so `mao improve …` and the palette print text, not JSON.

## Tests

```sh
pnpm exec vitest run plugins/self-improve   # 14 tests: collectors, bounds, redaction, review (rules, model, model failure), apply, contracts
```
