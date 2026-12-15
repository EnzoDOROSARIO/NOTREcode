/**
 * Memory of one process tree, the way the ledger records it. `phys_footprint` ("Footprint" in Activity Monitor, "Memory" in
 * the macOS UI) is the metric: RSS counts mapped binary pages and, on macOS, swings 2× with memory compression
 * (`plans/rss.md`), while the footprint of one build stayed within ±3 MB at idle.
 *
 * A bench process is rarely one process: a `serve` runs its plugin daemons beside it, a harness its own children, so the
 * tree rooted at the pid the bench spawned is summed, exactly as `/tmp/mem-compare/tools/tree-mem.sh` did.
 */
import { Effect } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

export interface TreeSample {
  readonly footprintMb: number
  readonly rssMb: number
  readonly procs: number
}

/** `footprint -p <pid>` prints `.... Footprint: 1392 KB` and, for a longer report, `phys_footprint: 12.3 MB`. */
const footprintLine = /(?:Footprint|phys_footprint):\s+([\d.]+)\s+(B|KB|MB|GB)/u

const footprintMbOf = (text: string) => {
  const match = footprintLine.exec(text)
  if (match === null) return Number.NaN
  const scale = match[2] === 'GB' ? 2 ** 10 : match[2] === 'MB' ? 1 : match[2] === 'KB' ? 1 / 1024 : 1 / 2 ** 20
  return Number(match[1]) * scale
}

const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    // `pgrep -P` exits 1 with no children and a pid may die between the walk and the read: an empty read is a fact here,
    // not an error, and the tree is summed from what is still there.
    return yield* spawner.string(ChildProcess.make(command, args)).pipe(Effect.orElseSucceed(() => ''))
  })

/** Every pid in the tree rooted at `root`, root included, depth first. */
const treePids = (root: number) =>
  Effect.gen(function* () {
    const pids = new Set([root])
    let frontier = [root]
    while (frontier.length > 0) {
      const children = yield* Effect.forEach(
        frontier,
        pid =>
          run('pgrep', ['-P', String(pid)]).pipe(
            Effect.map(text =>
              text
                .trim()
                .split('\n')
                .filter(line => line !== ''),
            ),
          ),
        {
          concurrency: 'unbounded',
        },
      )
      frontier = children
        .flat()
        .map(Number)
        .filter(pid => !pids.has(pid))
      for (const pid of frontier) pids.add(pid)
    }

    return [...pids]
  })

const sampleOne = (pid: number) =>
  Effect.gen(function* () {
    const [rss, report] = yield* Effect.all([run('ps', ['-o', 'rss=', '-p', String(pid)]), run('footprint', ['-p', String(pid)])], { concurrency: 2 })

    return { footprintMb: footprintMbOf(report), rssMb: Number(rss.trim()) / 1024 }
  })

/** Sums `footprint -p` and RSS over the tree; `procs` counts the pids still alive when they were read. */
const sampleTree = (pid: number) =>
  Effect.gen(function* () {
    const pids = yield* treePids(pid)
    const samples = yield* Effect.forEach(pids, pid => sampleOne(pid), { concurrency: 4 })

    const alive = samples.filter(sample => Number.isFinite(sample.rssMb) && sample.rssMb > 0)
    return {
      footprintMb: alive.reduce((total, sample) => total + (Number.isFinite(sample.footprintMb) ? sample.footprintMb : 0), 0),
      rssMb: alive.reduce((total, sample) => total + sample.rssMb, 0),
      procs: alive.length,
    } satisfies TreeSample
  })

/**
 * One sample per second over `seconds` seconds. The sleep is the sampling interval, not a wait for state: a freshly booted
 * Node process drops 30–70 MB after its first major GC (`/tmp/mem-compare`), which is why a scenario measures a window
 * and the ledger keeps its median.
 */
const window = (options: { readonly pid: number; readonly seconds: number }) =>
  Effect.gen(function* () {
    const samples: Array<TreeSample> = []
    for (let second = 0; second < options.seconds; second++) {
      if (second > 0) yield* Effect.sleep('1 second')
      samples.push(yield* sampleTree(options.pid))
    }

    return samples
  })

const ordered = (values: ReadonlyArray<number>) => values.toSorted((left, right) => left - right)

/** The rounded median/min/max the ledger stores for one scenario. */
const stats = (values: ReadonlyArray<number>) => {
  const sorted = ordered(values)
  const middle = Math.floor(sorted.length / 2)
  const median =
    sorted.length === 0 ? Number.NaN : sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
  const round = (value: number) => Math.round(value * 10) / 10
  return { median: round(median), min: round(sorted[0] ?? Number.NaN), max: round(sorted[sorted.length - 1] ?? Number.NaN) }
}

/** Memory sampling, in one place: the tree walk, the one-sample-per-second window and the statistics the ledger keeps. */
export class Samples {
  static readonly treePids = treePids
  static readonly sampleTree = sampleTree
  static readonly window = window
  static readonly stats = stats
}
