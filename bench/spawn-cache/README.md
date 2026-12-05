# Spawn cache: what was measured, and what was not

Owner ask O7: a subagent's brief should sit after the shared prefix so spawns cache as well as threads.
Implementation is chunks 1–3 of [plans/work/spawn-cache.v2026-11-29.md](../../plans/work/spawn-cache.v2026-11-29.md);
this folder holds the measurement and its limits.

## What actually diverged (chunk 1, measured)

Capturing the real serialized `models.invoke` requests of a same-route coordinator and child found exactly one
difference in the cacheable prefix: the child's system prompt ended with a lineage paragraph naming its parent
(`+ 241 bytes` in the fixture). Tools were already identical; the run id, timestamp, title and depth never reached a
request.

## The fix (chunk 2) and what it buys

The lineage paragraph became a `<thread-lineage>` user turn inserted just before the child's own task, so it is no
longer part of the prefix a provider caches. `plugins/delegation/test/prefix-bytes.bench.ts` measures the assembly on a
realistic prompt (agent prompt + a 40-rule AGENTS.md + memory digest + tool schemas, scripted provider, no tokens
billed):

Both columns are the same bench script, run on the code before and after the fix (the pre-fix sources restored with
`jj restore`):

| measure                                 | before the fix      | after the fix     |
| --------------------------------------- | ------------------- | ----------------- |
| parent cacheable prefix                 | 942 tok / 3 765 B   | 942 tok / 3 765 B |
| child cacheable prefix                  | 1 002 tok / 4 005 B | 942 tok / 3 765 B |
| tokens a spawn paid uncached, per child | 60                  | 0                 |
| child prefix hash equal to its parent   | no                  | yes               |

So each spawn stops paying 60 prefix tokens (240 B) uncached, on top of whatever the provider already served warm. The
lineage block itself is 68 tokens; the 8-token gap is the `---` separator bookkeeping the estimate counts differently
once the block is no longer a system section. Run it with `node plugins/delegation/test/prefix-bytes.bench.ts`.

## The named route: no benefit, and it cannot show one

The 2026-11-27 benchmark cited warm thread reuse 99 % against warm child 83 % at ~24 k tokens. **Those numbers are
DSH's, not maocode's**, and the route they were taken on (Mistral Vibe, `deepseek-v4-1-flash-1017`) is an _external CLI
agent_ in maocode (`plugins/agent-runtimes`). An external runtime spawns the vendor CLI with the pending thread text as
its prompt (`ExternalThreadHistory.prompt`) and never receives maocode's system prompt, tool specs, instructions or
memory. The lineage block never existed on that route, so moving it changes nothing there.

Measured anyway, 3 cold + 4 warm runs of the same task on `deepseek-v4-1-flash-1017` (2 requests each, `export.json`
usage, this Mac):

| run    | input tok | cached tok | reuse | wall  |
| ------ | --------- | ---------- | ----- | ----- |
| cold-3 | 24 909    | 14 080     | 57 %  | 4.8 s |
| cold-4 | 24 908    | 14 080     | 57 %  | 4.9 s |
| cold-5 | 24 908    | 14 080     | 57 %  | 5.4 s |
| warm-1 | 24 909    | 14 080     | 57 %  | 4.7 s |
| warm-2 | 24 912    | 14 080     | 57 %  | 5.5 s |
| warm-4 | 24 909    | 14 080     | 57 %  | 6.2 s |

Cold and warm are indistinguishable: the CLI caches its own fixed preamble (~14 k tokens) whatever the task, and that
preamble is not maocode's. No number here moved because of the fix, and none should have. `cost_usd` is `0.0` on every
run (subscription auth), so no cost could be reported separately either.

## Limits

1. No provider-side hit, latency or cost number exists for the **native** loop on this machine: it needs an API-key
   account and the live home carries only subscription CLIs (claude, codex, opencode, copilot; no `models.accounts`
   entry). What is proven for the native loop is byte equality and the assembly token count above, not provider hits.
2. A warm child also needs a warm parent, or a cold first sibling a few seconds earlier: chunk 3's stagger (3 s default)
   is what turns the byte equality into a hit for a batch. That spacing is tested on a virtual clock, not measured
   against a real provider cache.
3. The 60-token saving is small because a fixture lineage names one short-titled parent. A deep chain with long thread
   titles names more ancestors, so the saving grows; the mechanism is what matters, not the constant.
4. `bench/spawn-cache/run.sh` reproduces the Vibe matrix; it needs `vibe` signed in and bills the owner's subscription.

## Reproduce

```sh
node plugins/delegation/test/prefix-bytes.bench.ts          # native assembly, no tokens
bash bench/spawn-cache/run.sh /tmp/sc cold-1               # one Vibe run, prints its usage line
```
