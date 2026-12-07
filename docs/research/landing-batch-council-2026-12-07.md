# Landing batches: a two-provider council (2026-12-07)

Asked by the lead for the owner's idea of batching landing lines. Seats run through their official CLIs, read-only, answers verbatim: GPT 6.2 Sol (`codex exec -s read-only`) and DeepSeek 4.1 Flash (`briefs/flash-seat.sh`, OpenCode Go). The decided policy is the `Landing batches` row of [plans/09-decisions.md](../../plans/09-decisions.md); it is built in [tooling/land-queue](../../tooling/land-queue/README.md).

## Prompt

Answer from knowledge only; do not run commands or edit files. Be concrete and brief (under 400 words).

Context: a monorepo's landing queue. Agents push branches ("lines", 1-15 commits each). One consumer process lands them onto main: rebase each line onto main, run a gate, push. The gate is: static checks (typecheck, lint, format, codegen check; ~35 s, mostly remote-cache hits) in parallel with unit tests chosen by test selection (a per-test-file module dependency record; a change it cannot reason about — lockfile, toolchain config, unknown data file — falls back to the full unit suite, ~6-8 min on a 12-core box). Budget: a landing's checks should take at most 3 minutes. About 100 landings a day, bursts of 5-10 queued at once. Main has some known-failing tests (tracked in a list; a failure already red on main does not refuse a line). Flaky tests are rerun once alone.

Question: should the queue batch lines (stack N rebased lines, gate the stacked tip once, push all) and fall back to one-by-one only on failure? Using GitHub merge queue, bors-ng, Mergify, Zuul (speculative gating), Graphite's merge queue and Uber SubmitQueue as references, recommend:

1. Batch size (fixed? adaptive to queue depth or to recent failure rate?).
2. What to do when a batch fails: bisect, split in halves, or test each line alone? Cost in gate runs.
3. How the refusal names the guilty line (and avoids blaming an innocent line for a flake or a host failure such as an OOM-killed test run).
4. Interaction with test selection: the union of N lines' changes more often hits the full-suite fallback (one line touching the lockfile makes the whole batch run everything). Should lines that would trigger the full suite be batched separately, or should the batch be split by "selection class"?
5. Anything that makes batching unsafe (semantic conflicts between lines) and how the references handle it.
   End with a 5-line recommended policy.

## GPT 6.2 Sol

OUGABOUGA

**SHOWCASE**

1. **Batch up to four.** Take the ready FIFO prefix immediately, sized by queue depth and estimated gate time. Start with a fixed cap. Lower it if confirmed failures make recovery expensive. Mergify provides batching controls. Uber SubmitQueue uses predicted outcomes to prioritize speculative builds.

2. **Replay small batches one by one.** After a confirmed failure, gate each line on the main left by the preceding attempts. That costs `N + 1` gates. For larger batches, use bors-ng-style halving. Process the left half before rebuilding the right. Halving costs at most `1 + 2⌈log₂ N⌉` gates for one independent culprit and `2N − 1` in the worst case. Counts include the initial gate, before diagnostic retries.

3. **Refuse a reproducible failure on a specific base.** Report the line SHA, base SHA, failing check and rerun result. Match known reds by test and failure signature on that base. Rerun suspect tests once in isolation on the same candidate. Treat a passing rerun as flaky. Retry a host OOM on a healthy runner and hold the line if infrastructure remains unresolved.

4. **Separate by selection class within FIFO order.** Preflight selection on the rebased stack’s combined changes. End the fast batch before a full-suite line and gate that line alone. Split an otherwise selectable batch if its combined estimate exceeds the budget. The 6–8 minute full suite needs measured parallel sharding or an explicit slow-path exception.

5. **Gate the exact tip you push.** GitHub checks `merge_group` candidates. Graphite preserves stack order. Zuul rebuilds successors when a predecessor drops. A clean rebase can still produce a semantic conflict, so report the failing combination when both lines pass independently. Push atomically against the tested base. If every intermediate tip must pass, gate each prefix.

**Recommended policy**

1. Take up to four ready FIFO lines without waiting to fill the batch.
2. Gate the combined tip and give full-suite lines a singleton path.
3. Replay confirmed failures in order, using halving only above four.
4. Refuse only reproducible regressions and report the tested base.
5. Push the exact green tip and revalidate whenever its base or membership changes.

## DeepSeek 4.1 Flash

Yes—batch, but bounded/adaptive, and never let one full-suite trigger poison a normal batch.

1. **Batch size:** start fixed at 4, cap 8. Grow toward cap only when queue depth ≥6 and recent batch failure/flake rate is low (<10%); shrink to 2 after two consecutive batch failures. Do not use unbounded “all queued” batching.

2. **Failure handling:** first rerun the failed batch alone once. If it passes, treat as flake and continue. If host/OOM/infra, retry, do not blame. If reproducibly red, bisect halves recursively. For one culprit, cost ≈ 1 initial + ceil(log2 N) gate runs (N=8 → ~4 runs); testing each line alone costs N runs. For multiple culprits, bisection costs O(k log N), worst O(N). Test-each-alone only when bisection shows many independent failures or combined-only conflicts.

3. **Naming the guilty line:** refuse/annotate the batch first, not individual PRs. Only name a line when its isolated gate fails reproducibly. If the batch fails but every line passes alone, report a batch semantic/order conflict, not a guilty line. Never attribute a flake or infra retry.

4. **Test selection:** partition before batching by selection class: normal-selected vs full-suite-fallback. Batch normal-selected lines together; gate fallback lines alone or in a dedicated full-suite lane. If the union of normal lines itself triggers fallback, split out the triggering line or gate that union alone—do not mix.

5. **Unsafe cases:** same files/tests, migrations/schema, lockfile/toolchain/codegen, order-dependent tests, feature-flag interactions, and semantic conflicts where lines pass alone but fail together. GitHub/Mergify/Graphite test the exact merged group; Zuul models dependency graphs; bors/Uber bisect/speculate. On combined-only failure, isolate, reorder, or serialize rather than blame.

**Recommended policy**

1. Batch normal-selected lines in groups of 4; cap 8 only at depth ≥6 with low failure rate; shrink to 2 after repeated failures.
2. On batch failure: one clean rerun; infra/flake retry; then recursive bisection.
3. Refuse batch first; name a line only after isolated reproducible failure; combined-only failure = conflict.
4. Keep full-suite-fallback lines out of normal batches; split any union that triggers fallback.
5. Avoid batching overlapping/high-risk lines; serialize on semantic conflict.
