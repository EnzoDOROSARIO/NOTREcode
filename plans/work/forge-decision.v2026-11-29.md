# Forge decision — no unified program, keep F1/F5

> Versioned 2026-11-29 from the lead thread's working copy (`plans/forge-answer.md`). Machine-local paths and the box
> hostname are removed; measurements are the ones actually recorded, with the hardware named by model. Nothing here
> was re-run for this file.

Status: `DECIDED` for A11 (reject), `DECIDED` for S9 (keep). Both answers stand on the evidence below, not on a
future measurement.

## Verdicts

1. **A11 — `REJECTED`.** Do not build one inlined program per profile. Flattening the module graph made the shipped
   Bun artifact larger in memory at idle and slower on substantial commands in a fresh Linux rerun, and it did not
   demonstrate a steady-state CPU win. Compiling a contribution chain does cut dispatch cost in isolation, but that is
   a different optimization: tighten per-generation `compilePlan` closures if dispatch shows up in a workload
   profile. Do not ship a second execution path to save microseconds on a stripped-down fixture.
2. **S9 — `DECIDED`, keep F1 and F5 on main.** F1 gives opt-in boot attribution; F5 makes an eligible query do less
   work instead of trying to load the same work faster. F1 landed in `jj:bcaeb858`, F5 in `jj:432df1cc`;
   `jj:61be07ea` is the macOS report, not either implementation.

## Evidence

The requested working plans were absent from the named checkout, so the verdict rests on the owner's scratch plans
(Forge v2 resume row, Forge v2, predecessor), the landed startup comparison in [bench/forge](../../bench/forge/README.md)
and the Bun/Node PoCs in the prototype workspace. The Linux box was reachable over SSH; retained prebuilt binaries were
used, not a new build. Hardware: AMD Ryzen 7 3800X, 8C/16T, WSL2, Node 24.22.3. Apple M4 Mac16,1 for the archived macOS
numbers, Node 24.11.1, unpinned.

| Measurement | Hardware | Command | Number | Effect on verdict |
| --- | --- | --- | --- | --- |
| Bun `serve`, ready then 3 s idle; chunked → single graph | Linux box; prebuilt Bun 1.4.2 per PoC metadata | A | Ready **249.1 → 279.0 ms**; RSS **152.8 → 160.2 MiB**; PSS **150.4 → 157.9 MiB**. PSS p10–p90: 150.1–151.0 vs 156.8–158.1. | **Supports no-build.** Worse early idle memory, not a long-run test. |
| Bun `status --json`; chunked → single graph | Same binaries | A | Wall **238.8 → 258.5 ms**; CPU **400 → 430 ms**; peak RSS **142.2 → 148.0 MiB** | **Supports no-build.** Process-lifetime CPU, not steady-state CPU. |
| Bun scripted `-p hi`; chunked → single graph | Same binaries | A | Wall **516.6 → 542.7 ms**; CPU **780 → 815 ms**; peak RSS **182.6 → 188.0 MiB** | **Supports no-build.** Fresh process for every turn. |
| Bun cheap paths; chunked → single graph | Same binaries | A | `--version` **40.4 → 34.9 ms**; `--help` **109.1 → 107.0 ms**; `threads list` **198.4 → 205.1 ms** | **Counterpoint:** small floor win on version/help, not a workload or memory win. |
| Warm dispatch, one guard/around/impl/finalize chain | Linux box; Node 24.22.3, one core | B | `kernel.invoke` **6,789 ns/call**; `plan.run` **5,332 ns**; hand-forged chain **581 ns** | **Counterpoint for dispatch specialization, not bundling.** ~6.2 µs ceiling per call on this fixture; the forged path skips real obligations. |
| F5 `config get`, F1 on both sides | Linux box historical Node bundle, cores 0–3; Mac historical Node 24.11.1, unpinned | C, D | **Archive counts only:** Linux 53 → 4 setup rows; both Mac reports 54 → 4. Historical wall and phase timings **`unverified`** as fresh runs. | **Supports keep.** Same-base archived reports put the change in plugin resolution/registry, not a general speedup. Help, status and already-narrowed threads lists keep their boot sets. |
| F1 trace-off cost; F5 shipped Bun gain | Not measured | None | **`unverified`** | Trace-enabled Node A/B isolates F5, not F1 cost. Source shows the trace-off path returns the effect/layer unchanged; no measured "zero overhead". |
| Node V8 snapshot; older Mac `minimal` static profile | Not rerun | Historical commands in the snapshot PoC and Mac spike | **`unverified`** | Not the decision baseline: the snapshot is a Node-only startup mechanism; the older Mac comparison was contended, Node-only and lacked parity. |
| Post-warmup CPU per completed unit and sustained memory under matched server load | Linux box, target shipped Bun | E, not run | **`unverified`** | Missing measurement; not evidence of equal CPU. |

### How A, B, C and D were run

1. **A.** SSH with a clean environment (`env -i HOME="$HOME" PATH=/usr/bin:/bin`), reusing the PoC's `spec-bun.json`
   with cwd, project and both homes overridden to fresh scratch directories, `MAOCODE_SHARED_SERVER=off`, a scripted
   model and a dummy `MAOCODE_SECRET_BENCH_TOKEN`. `serve` on `127.0.0.1:0`. Affinity 4–7; 15 pairs for ordinary
   commands, 10 for the turn, 6 for `serve`; 3 warmups per variant (1 for `serve`); load average 0.24 → 0.83 (1 min).
   Direction on status, turn and idle memory agrees with the original Bun run. This compares the PoC **as built**
   (single CJS graph vs shipped-style bytecode), not a factorial test of graph shape versus format or of future
   profile tree-shaking.
2. **B.** `taskset -c 8 node poc/forge-kernel/dispatch.ts 200000`. The fixture does not measure memory and omits
   decision logging, denial details, observers and scoped/keyed cases. Bundling modules does not itself remove the
   per-call plan and generation semantics measured there.
3. **C.** Recorded Linux command, not rerun; those artifact directories no longer existed on the box. Hardware
   identity comes from host history and SSH, not from a CPU field in that report. Do not combine difference-of-medians
   with the median of paired differences.
4. **D.** Archived macOS command plus a failed rerun: the runner infers failure from error text rather than the child's
   exit status, and the retained pair was a different base (`@maocode/decide` unavailable in both scratch homes).
   Discard all timings from that attempt. The source supports the decision independently: the F1 opt-in branch, F5's
   query-only selection and the full-boot fallback. Serve, plugin-loading commands, mutations and runtime introspection
   are not the optimization target.

## Decision and flip threshold

**Do not build the unified program. Deciding cost: maintenance.** A second execution artifact needs
key/invalidation coverage, deterministic initialization, runtime native resources, trust/permission parity, dynamic
plugins, hot reload/pins and full fallback. Those are recurring costs, not one bundler flag; the snapshot PoC found
actual initialization and native-handle failures. Keep F1/F5 and the normal lazy boot path. Do not bundle the v2
derived-data cache, V8 snapshot or kernel AOT into this decision. A small data cache is a separate hypothesis: profile
after F5 before paying its invalidation cost.

Flip only if a parity-correct, same-base Bun prototype beats the best non-forged control across both profiles in
**two 15-pair passes**: at least **15 % lower CPU per completed unit**, or at least **15 % and 20 MiB lower sustained
PSS**; the paired p10–p90 interval must exclude no improvement on the winning metric. The other resource metric and
p95 batch latency must not worsen by more than **5 %**, and no startup or existing footprint budget may regress. Even
the microbenchmark's ~91 % dispatch reduction needs that exact dispatch shape to account for roughly one-sixth of real
server CPU to reach the CPU gate. These are proposed investment thresholds, **not** replacements for the repo's
[warm <50 ms, cold <200 ms and per-scenario footprint targets](../03-harness.md#performance-budgets). Linux PSS is not
macOS `phys_footprint`, and a full `config get` is not the floor startup scenario.

## Recorded alongside

1. `plans/31-deferred.md` gains the "Forged unified program" `DEFERRED` row.
2. The startup capability line stays the lazy-boot one (`VISION` §16.20): help skips runtime boot, eligible bundled
   one-shot queries load only the built-ins they need and fall back to full boot, boot phase timings are opt-in. No
   forge product line.
