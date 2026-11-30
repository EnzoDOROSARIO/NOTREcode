/* oxlint-disable antislop/no-export-bag -- bench/ is evidence, not product code: these are the cells, the argv reader and the runner one report is reproduced from, and a namespace class would only add a level between the test and the matrix it asserts. */
/**
 * What the generated command table costs a *shipped* `mao`: two prebuilt artifacts per runtime, one normal and one with
 * the generated rows removed for this measurement only, run alternately so the machine's load lands on both sides.
 * `apps/cli/bench/generated-table.ts` times the same work in process, from sources; this times the delivered commands.
 *
 * Build the pair once, in temporary build directories — nothing here patches a source tree:
 *
 *     node apps/cli/build.ts --no-web --out-dir /tmp/gcs/normal                        # artifact A
 *     # artifact B: the same commit in a scratch `git worktree`, with the first statement of `generatedFor.args` in
 *     # `src/exposed/load.ts` returning `generatedCommands.none`, so the table is never planned there; the patch is
 *     # never committed.
 *     node apps/cli/build.ts --no-web --out-dir /tmp/gcs/none
 *
 * Both builds carry `mao.mjs` (the Node bundle) and `mao-bun-bytecode` (the Bun binary). Then, on a home whose manifest
 * is current (one `mao health list --json` there, with either artifact):
 *
 *     MAOCODE_HOME=<home> node apps/cli/bench/generated-command-startup.ts \
 *       --node-a /tmp/gcs/normal/mao.mjs --node-b /tmp/gcs/none/mao.mjs \
 *       --bun-a /tmp/gcs/normal/mao-bun-bytecode --bun-b /tmp/gcs/none/mao-bun-bytecode --runs 15
 *
 * The three workloads are the ones a shell pays between keystrokes and a lost user pays on `--help`: the root `--help`
 * (lists the table), `ops --help` (a hand-written group's help), and `completions zsh` (a static script). Every cell runs
 * `--runs` pairs per side in the order it names (`a-first` or `b-first`), so both orders contribute samples to every
 * column, and records stdout bytes, p50/p90 and whether stderr carried the opt-in boot table. A side that exits nonzero
 * or prints nothing fails the run: a faster failure is not a measurement.
 */
import { Result, Schema } from 'effect'

/** One command a person's shell runs between keystrokes, or the `--help` they type when nothing answers. */
export interface Workload {
  readonly name: string
  readonly argv: ReadonlyArray<string>
}

/** The delivered commands T7 claims nothing about, plus the control that reads no manifest. */
export const workloads: ReadonlyArray<Workload> = [
  { name: '--help', argv: ['--help'] },
  { name: 'ops --help', argv: ['ops', '--help'] },
  { name: 'completions zsh', argv: ['completions', 'zsh'] },
]

/** The artifact A is the tree's own build; `node` runs `mao.mjs`, `bun` a bytecode binary spawned directly. */
export const runtimes = ['node', 'bun'] as const
export type Runtime = (typeof runtimes)[number]

/** Which artifact goes first in a pair. Both orders exist so a pass cannot be read as an order effect. */
export const orders = ['a-first', 'b-first'] as const
export type Order = (typeof orders)[number]

export type Side = 'a' | 'b'

const sides: ReadonlyArray<Side> = ['a', 'b']

export interface Cell {
  readonly runtime: Runtime
  readonly workload: Workload
  readonly order: Order
}

/** `<runtime> · <workload> · <order>`, the label every sample and every refusal carries. */
export const idOf = (cell: Cell): string => `${cell.runtime} · ${cell.workload.name} · ${cell.order}`

/** Runtime × workload × order: twelve cells, and every one of them runs. */
export const cells: ReadonlyArray<Cell> = runtimes.flatMap(runtime => workloads.flatMap(workload => orders.map(order => ({ runtime, workload, order }))))

interface Artifacts {
  readonly a: string
  readonly b: string
}

export interface BenchPlan {
  readonly artifacts: Readonly<Record<Runtime, Artifacts>>
  /** Invocations per side per cell: each pair is one A and one B, in the cell's order. */
  readonly pairs: number
  /** Set `MAOCODE_BOOT_TRACE=1` for every invocation, so each sample records whether the phase table was written. */
  readonly bootTrace: boolean
}

class BenchRefusal extends Schema.TaggedError<BenchRefusal>()('BenchRefusal', {
  message: Schema.String,
  hint: Schema.String,
}) {}
export type Refusal = BenchRefusal

const usage =
  'node apps/cli/bench/generated-command-startup.ts --node-a <mao.mjs> --node-b <mao.mjs> --bun-a <mao-bun> --bun-b <mao-bun> [--runs <pairs>] [--boot-trace]'

const refused = (message: string) =>
  new BenchRefusal({
    message,
    hint: `Pass both artifacts of each runtime, from the build recipe at the top of this file: ${usage}`,
  })

/** The flag's value, or a refusal when it is missing: a plan with one artifact is not a comparison. */
const valueOf = (argv: ReadonlyArray<string>, flag: string): Result.Result<string, Refusal> => {
  const indexes = argv.flatMap((arg, index) => (arg === flag ? [index] : []))
  if (indexes.length === 0) return Result.fail(refused(`${flag} is required`))
  if (indexes.length > 1) return Result.fail(refused(`${flag} was passed ${indexes.length} times`))
  const value = argv[(indexes[0] ?? 0) + 1]
  if (value === undefined || value.startsWith('--')) return Result.fail(refused(`${flag} needs a path`))
  return Result.succeed(value)
}

const knownFlags = new Set(['--node-a', '--node-b', '--bun-a', '--bun-b', '--runs', '--boot-trace'])

/**
 * The argv a report is reproducible from, or the one sentence that says what is missing. Unknown flags are refused
 * rather than ignored: a typo would otherwise measure the default plan and be written down as what was asked for.
 */
export const parsePlan = (argv: ReadonlyArray<string>): Result.Result<BenchPlan, Refusal> =>
  Result.gen(function* () {
    const unknown = argv.filter((arg, index) => arg.startsWith('--') && !knownFlags.has(arg) && !argv[index - 1]?.startsWith('--'))
    const firstUnknown = unknown[0]
    if (firstUnknown !== undefined) return yield* Result.fail(refused(`${firstUnknown} is not a flag of this bench`))
    const paths = {
      nodeA: yield* valueOf(argv, '--node-a'),
      nodeB: yield* valueOf(argv, '--node-b'),
      bunA: yield* valueOf(argv, '--bun-a'),
      bunB: yield* valueOf(argv, '--bun-b'),
    }
    const runsFlag = argv.indexOf('--runs')
    const rawPairs = runsFlag === -1 ? undefined : argv[runsFlag + 1]
    if (runsFlag !== -1 && rawPairs === undefined) return yield* Result.fail(refused('--runs needs a pair count'))
    const pairs = rawPairs === undefined ? 10 : Number(rawPairs)
    if (!Number.isInteger(pairs) || pairs < 1)
      return yield* Result.fail(
        new BenchRefusal({
          message: `--runs must be a whole number of pairs, not ${String(rawPairs)}`,
          hint: `Pass --runs 15 for fifteen A/B pairs per cell: ${usage}`,
        }),
      )
    return {
      artifacts: {
        node: { a: paths.nodeA, b: paths.nodeB },
        bun: { a: paths.bunA, b: paths.bunB },
      },
      pairs,
      bootTrace: argv.includes('--boot-trace'),
    } satisfies BenchPlan
  })

/**
 * The command one sample runs. A Node artifact is a bundle the runtime starts; a Bun artifact is the executable itself,
 * which is why the two runtimes are two shapes and not a flag on one.
 */
export const invocationOf = (plan: BenchPlan, cell: Cell, side: Side): { readonly command: string; readonly args: ReadonlyArray<string> } => {
  const artifact = plan.artifacts[cell.runtime][side]
  return cell.runtime === 'node' ? { command: 'node', args: [artifact, ...cell.workload.argv] } : { command: artifact, args: [...cell.workload.argv] }
}

/** The pairs in the order the cell names, so a whole cell is one alternating sequence. */
export const sidesInOrder = (order: Order): ReadonlyArray<Side> => (order === 'a-first' ? sides : [...sides].reverse())
