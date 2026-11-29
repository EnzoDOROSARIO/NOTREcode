# Spawn cache: a child's brief goes after the shared prefix

Status: `MUST` 2026-11-27 (owner answered "yes" to O7: "DSH put the subagent brief after the shared prefix so spawns
cache as well as threads — do the same in maocode and prove it"). Chunks 1–3 landed 2026-11-29; chunk 4 measured with
the limits below.

## Evidence and limits

The 2026-11-27 benchmark reported warm thread first-request reuse 23 808/23 973 (99 %) against warm child
20 224/24 242 (83 %), at ~24 k tokens, and simultaneous cold starts both missing. Two corrections came out of chunk 1:

1. Those numbers are **DSH's**, not maocode's, and the route they were taken on (Mistral Vibe,
   `deepseek-v4-1-flash-1017`) is an **external CLI agent** in maocode: `plugins/agent-runtimes` spawns the vendor CLI
   with the pending thread text only (`ExternalThreadHistory.prompt`) and never sends maocode's system prompt, tools,
   instructions or memory. The lineage block never existed there. Re-measured on that route (3 cold + 4 warm): cold and
   warm both reuse 57 % of 24 909 tokens, because the CLI caches its own fixed preamble, which is not ours. **No benefit
   is claimed on that route, and none should appear there.**
2. Capturing maocode's own serialized `models.invoke` requests showed exactly one divergence in the cacheable prefix:
   the child's system prompt ended with a lineage paragraph naming its parent (`+ 241 B` in the fixture). Tools were
   already identical; the run id, timestamp, title and depth never reached a request.

## Chunks

1. **Measure** (landed). Capture the real serialized `models.invoke` request of a coordinator and its child, sanitized,
   and diff on the two parts a provider caches: tools, then system. Result: one divergence, the lineage block. Tests:
   `plugins/delegation/test/spawn-cache.test.ts` plus its diff helper `shared-prefix.ts` — the real requests compared part
   by part, and a deliberately different agent reported as a real difference rather than a shorter match.
2. **Fix** (landed). The lineage paragraph left the system prompt and became a `<thread-lineage>` user turn inserted just
   before the child's own task. Tools and the system prompt are now byte-identical to the coordinator's; nothing
   per-child sits in the prefix. No authority moved (the child's tool set still comes from its own agent, asserted to be
   a subset of the coordinator's, and a different agent stays a different prefix). Injection and role semantics are
   tested: the identity is never a system instruction, and it precedes the task.
3. **Stagger** (landed). `staggerMillis` now defaults to 3 000 ms (was off) and is configurable through the runtime
   built-in (`plugins.builtin.delegation.config.staggerMillis`, 0 disables). Only a batch of two or more is spaced, so a
   singleton never waits. The wait is interruptible: a cancelled `agent.delegate` cuts it and disables the wake trigger,
   so no run is left half-started. Tests on a virtual clock: exact spacing, the default, singleton, cancellation, a
   refused start, and every start having its wake trigger already.
4. **Benchmark** (measured). See [bench/spawn-cache/README.md](../../bench/spawn-cache/README.md): assembly measured
   before and after the fix on a realistic prefix (agent prompt + a 40-rule AGENTS.md + memory digest + tool schemas):

| measure                                 | before  | after |
| --------------------------------------- | ------- | ----- |
| parent cacheable prefix                 | 942 tok | 942 tok |
| child cacheable prefix                  | 1 002 tok | 942 tok |
| tokens a spawn paid uncached, per child | 60      | 0     |
| child prefix hash equals its parent's   | no      | yes   |

   The named route was re-measured too, unchanged at 57 % cold and warm, for the reason in §Evidence.

## Progress

| # | Chunk      | State   | Proof                                                                |
| - | ---------- | ------- | -------------------------------------------------------------------- |
| 1 | Measure    | landed  | `spawn-cache.test.ts` (real requests, diff, negative agent)           |
| 2 | Fix        | landed  | `agent-modes.test.ts` (fails pre-fix on system equality), delegation tests |
| 3 | Stagger    | landed  | `spawn-cache.test.ts` virtual-clock cases                             |
| 4 | Benchmark  | measured | `plugins/delegation/test/prefix-bytes.bench.ts`, `bench/spawn-cache/README.md` |

**Resume here:** all four chunks are done. Open follow-ups live in [plans/31-deferred.md](../31-deferred.md): a
provider-side native measurement needs an API-key account this machine does not have.

## Limits

1. No provider-side hit, latency or cost number exists for the **native** loop here: it needs an API-key account, and the
   live home carries subscription CLIs only. Proven for the native loop: byte equality and the assembly token count.
2. Turning byte equality into a hit needs a warm parent or a cold first sibling a few seconds earlier; chunk 3's default
   stagger is that mechanism, tested on a virtual clock, not measured against a real provider cache.
3. The saved constant (60 tokens, 240 B) is small because the fixture lineage names one short-titled parent. A deep chain
   with long titles names more ancestors, so it grows; the mechanism is the claim, not the constant.
4. `bench/spawn-cache/run.sh` reproduces the Vibe matrix; it needs `vibe` signed in and bills the owner's subscription.
