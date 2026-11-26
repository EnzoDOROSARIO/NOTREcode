# lazy-boot: what a one-shot command loads

The numbers behind the lazy-boot chunks in `.tmp/plans/lazy-boot.md`. See also plans/03-harness.md "Performance budgets".

## Method

Machine: Apple M4, macOS, Node 24.11.1 (`fnm`, repo `.node-version`), hyperfine 2.0.0. The machine runs a dozen other
agents, so wall time swings with the load: every row records `/usr/bin/uptime` next to it. **Compare instructions, CPU
ms and module counts, never wall time.**

Every run uses a **fresh `MAOCODE_HOME`** (an empty directory; a copy of `~/.maocode` whose profile extends `full` is
refused with `GenerationRejected` on this base commit, so the profile-layering numbers of the plan are not reproducible
here) and an **empty project directory** as `MAOCODE_PROJECT`, so no plugin file is loaded. Warm up first, or the first
run refreshes the command manifest (key = build) and boots everything.

### Retired instructions and CPU

    export MAOCODE_HOME=/tmp/lb-c/after/home MAOCODE_PROJECT=/tmp/lb-c/project
    node apps/cli/src/main.ts -h                                   # writes the command manifest once
    node apps/cli/src/main.ts threads list                         # first boot after the manifest
    hyperfine -N --warmup 2 --runs 8 --export-json /tmp/lb-c/after/hf-threads.json \
      'node apps/cli/src/main.ts threads list'
    # per measurement: time_wall_clock, time_cpu, instructions, cpu_cycles, memory_peak_resident

`hyperfine` on this macOS reports `instructions` and `cpu_cycles` per run; the medians below are the medians of the
`--export-json` measurements.

### Loaded module count

A load hook counts the distinct `file:` URLs Node loads, one count line per run:

    // /tmp/lb-c/hook.mjs
    import { appendFileSync } from 'node:fs'
    import { registerHooks } from 'node:module'
    const loaded = new Set()
    registerHooks({
      load(url, context, nextLoad) {
        if (url.startsWith('file:')) loaded.add(url)
        return nextLoad(url, context)
      },
    })
    process.on('exit', () => appendFileSync(process.env.MODULE_COUNT_FILE, `${loaded.size}\n`))

    export MAOCODE_HOME=/tmp/lb-c/after/home MAOCODE_PROJECT=/tmp/lb-c/project \
           MODULE_COUNT_FILE=/tmp/lb-c/after/counts/threads.txt
    for i in 1 2 3; do node --import file:///tmp/lb-c/hook.mjs apps/cli/src/main.ts threads list; done

The no-op hook itself costs ~+2 % instructions (plans/lazy-boot §6.5): it is in both sides of every row, never shipped.

## 2026-11-26 18:33, load 30.7–44.6

`node apps/cli/src/main.ts threads list`, fresh home and project. "before" is the parent commit (`1019bd11`), "after"
the C chunk (capability entries load their plugins on demand).

| Measure                              | before    | after     | delta                                        |
| ------------------------------------ | --------- | --------- | -------------------------------------------- |
| Retired instructions (median of 8)   | 7 781.6 M | 6 789.6 M | −12.8 %                                      |
| CPU time (median of 8)               | 1.690 s   | 1.525 s   | −9.8 %                                       |
| Loaded modules                       | 581       | 505       | −76 (−13.1 %)                                |
| Peak RSS (median of 8)               | 249 MB    | 215 MB    | −34 MB                                       |
| Wall clock (median of 8, load-bound) | 7.05 s    | 7.44 s    | not a signal                                 |
| `mao -h` loaded modules              | 61        | 61        | unchanged: root help never loads the profile |

`threads list` was measured with the same `MAOCODE_HOME` kind on both sides; the plan's larger absolute counts (1 113 →
965 modules) came from a home whose profile enabled every capability, which this base commit cannot boot here.

## Reproduce

1. Two jj workspaces on the same base: `main@origin` for "before", the chunk for "after"; `pnpm install --offline
   --frozen-lockfile` in the "after" one.
2. `mkdir -p /tmp/lb-c/{before,after}/{home,counts} /tmp/lb-c/project`, then run the two blocks above from each
   workspace root with its own home.
3. `uptime` before and after each hyperfine run; keep the load in the record.
