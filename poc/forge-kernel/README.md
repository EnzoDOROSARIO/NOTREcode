# forge-kernel — ceiling of compiling contribution chains into straight-line code

What would partial evaluation of the kernel buy for steady-state operation latency? `dispatch.ts` runs the same plugin
code (one impl, one `admit` guard, one `around` wrapper, one `finalize` mapper on `threads.list`, from the kernel's own
fixtures) through four paths:

1. the impl alone;
2. `kernel.invoke` (context read, pin and generation checks, plan cache, inflight tracking, `provideService(Kernel)`);
3. the compiled plan's `run` without the invoke wrapper (`compilePlan` from `packages/kernel/src/plan.ts`);
4. hand-forged code: what a generator would emit for this profile, the same four closures in their resolved order with no
   registry, plan or context work.

`node poc/forge-kernel/dispatch.ts 200000` (or `bun …`), `taskset -c 4`, median of 5 rounds after 20 000 warm-up calls.

## Numbers (Linux box, Ryzen 7 3800X; ns per call)

| Path                                                   | Node 24.22.3 | Bun 1.4.2 |
| ------------------------------------------------------ | ------------ | --------- |
| impl alone                                             | 262          | 111       |
| `kernel.invoke`, impl only                             | 1 789        | 1 156     |
| forged straight-line, admit + around + impl + finalize | **573**      | **319**   |
| compiled plan `run`, no invoke wrapper                 | 5 112        | 2 766     |
| `kernel.invoke`, admit + around + impl + finalize      | 6 561        | 3 969     |

1. Forged code is 11.4× (Node) / 12.4× (Bun) faster per call than `kernel.invoke` with three contributions, and the
   plan's generic composition (5.1 µs), not the invoke wrapper (1.4 µs), is most of the cost.
2. In absolute terms this is ~6 µs per call. A cold `status` takes 243 ms; a turn issues hundreds of operations, so
   dispatch is a few milliseconds of a turn and invisible at process start. It matters for a long-lived `serve` under
   load, not for startup.
3. Most of the gap should be reachable without an ahead-of-time artifact (not measured): `compilePlan` already runs once per generation and
   plan key, so it can emit tighter closures (no per-call verdict bookkeeping when no guard can defer or ask, no
   explanation work on the hot path). That keeps hot reload, pins and scopes exactly as they are.

## Limits

One operation shape, synchronous impl, no scoped or keyed contributions, no observers. The forged variant skips the
decision log and the `OperationDenied` path's details; a real generator must reproduce both, and the parity tests the
plan lists.
