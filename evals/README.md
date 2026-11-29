# @maocode/evals

Benchmarks that compare how an agent does with plain tool calls (`toolMode: 'tools'`) and with code mode (`toolMode: 'codemode'`, `@maocode/codemode`) on the same model. Run them once in a while, not with every test run: a real run spends tokens.

## Run

```sh
# Dry run: scripted model, no key, no tokens. Checks the pipeline end to end (~6 s).
pnpm run eval -- --dry

# Real run on DeepSeek flash, the default model, with the key from the environment.
export DEEPSEEK_API_KEY=…            # read as secret:DEEPSEEK_API_KEY, never written anywhere
# deepseek/deepseek-flash is DeepSeek's own id and @maocode/models prices it (peak rates), so no --price.
pnpm run eval -- --model deepseek/deepseek-flash

# Any OpenAI-compatible server: the provider prefix names the account, --base-url the server.
pnpm run eval -- --model myproxy/qwen3-coder --base-url https://llm.example.com/v1 --key-env MYPROXY_API_KEY
```

| Flag                      | Default                   | What                                                                                                                                    |
| ------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--dry`                   | off                       | Scripted model: each task has a scripted tools-mode and codemode transcript; tokens are estimated (4 characters per token).             |
| `--model provider/name`   | `deepseek/deepseek-flash` | `deepseek/*`, `openrouter/*`, `openai/*`, `anthropic/*`, or any prefix with `--base-url`.                                               |
| `--modes a,b`             | `tools,codemode`          | Which tool modes to compare (`both` is not benchmarked yet).                                                                            |
| `--tasks a,b`             | all                       | Task ids (below).                                                                                                                       |
| `--key-env NAME`          | `<PREFIX>_API_KEY`        | Environment variable with the API key, used as `secret:NAME` by the models plugin. Missing key: the run stops before calling the model. |
| `--base-url URL`          | —                         | OpenAI-compatible base URL for a provider maocode does not know.                                                                        |
| `--price in,out[,cached]` | provider catalog          | Dollars per million tokens, for the cost column when `@maocode/models` has no price for the model (it prices both DeepSeek direct ids). |
| `--max-steps N`           | 30                        | Agent `maxSteps` per task.                                                                                                              |
| `--timeout-ms N`          | 300000                    | Wall-time limit per task run.                                                                                                           |
| `--out DIR`               | `evals/results`           | Where `<timestamp>-<model>.json` and `.md` go.                                                                                          |

Each (task, mode) runs on a fresh installation home and temp workspace through the real stack: local runtime, `models.invoke`, agent-loop, tools-core (`fs.read/write/edit/glob/grep`, `shell.run`), code mode. No approval plugin is loaded (full auto). Runs are sequential so wall times compare.

## Tasks

| Id                          | Category        | What the agent must do                                                                   | Why it is here                                  |
| --------------------------- | --------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `rename-function`           | multi-file-edit | Rename `calcTotal` → `computeTotal` across definition, imports and calls in 4 files.     | Grep + read + edit loop.                        |
| `fix-failing-test`          | fix-test        | `node test/math.test.js` fails; fix the bug in src/ (not the test) and re-run.           | Shell + diagnosis; little to batch.             |
| `replace-deprecated-logger` | refactor        | Swap the `oldLog` import and 12 `oldLog.write(` calls for `logger.info(` across 6 files. | Same edit, many files.                          |
| `todo-report`               | aggregation     | Count TODOs per file across 24 files into `todo-report.json`.                            | Aggregation a grep can answer.                  |
| `revenue-by-customer`       | aggregation     | Read 30 order JSON files, write revenue per customer and the top customer.               | Where code mode should shine: many reads, math. |
| `largest-module`            | aggregation     | Find the longest of 15 files.                                                            | Many reads, one number back.                    |
| `bump-version`              | multi-file-edit | 2.4.1 → 2.5.0 in 4 files, leave CHANGELOG.md untouched.                                  | Precision: a trap file.                         |
| `license-headers`           | multi-file-edit | Add an SPDX header to the 8 of 12 files missing it, without duplicates.                  | Many small writes, conditional.                 |

Every task has a deterministic check on the workspace afterwards (file contents, or the test passing); success means the run completed and the check passed.

## Results

`evals/results/<timestamp>-<model>.json` (Schema `EvalReport`: one `EvalResult` per task and mode: success, detail, final run state, model calls, input/cached/output tokens, cost in micro-dollars, whether usage was measured, wall ms, model tool calls, workspace operations that ran) and a markdown summary next to it: per-mode totals, then every task side by side. Tokens and cost come from the models plugin's `Finish` parts (`models.invoke` observe), tool calls from the `ToolCall` parts, operations from an observe on the workspace operations, so a program's inner calls are counted the same as direct ones.

The committed `2026-11-24T09-31-03-525Z-scripted_dry-run-dry.md` is a dry run: it proves the pipeline, not a model. Its token numbers are estimates from scripted transcripts (codemode: 2 model calls and 1 tool call per task instead of 3–5 and 2–33, about 40% fewer estimated input tokens); only a real run says whether a model writes working programs.

## Tests

`pnpm exec vitest run evals` runs the dry run once (system project; `pnpm run test:system` includes it): every task passes in both modes, codemode uses one program, the JSON decodes as `EvalReport`, the summary has the per-mode rows. Real runs are never part of `pnpm test`.

## Open

1. No real-model numbers yet: run `pnpm run eval` with a key and commit the summary. `@maocode/models` prices both DeepSeek direct ids now, so the default needs no `--price`; the cost column still reads $0.0000 on a real run because `providerFor` in `src/runner.ts` replaces the provider catalog with a one-entry catalog that carries no price unless `--price` is given, so it never sees the catalog prices. Keep the provider catalog when `--price` is absent.
2. One attempt per task and mode; model variance needs `--repeat N` and a mean/spread.
3. The failure detail says the run state and the check result, not the model's last message or the run's error; add them from `runs.get`/`messages.list` when a real run fails for an unclear reason.
4. `both` mode and a prompt-only variant (code mode with `code.api` instead of the inline declarations) are not benchmarked.
