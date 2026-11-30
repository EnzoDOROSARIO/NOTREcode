/* oxlint-disable antislop/no-export-bag -- bench/ is evidence, not product code: the modes, the transcript reader and the runner one report is reproduced from, and a namespace class would only add a level between the test and the frames it asserts. */
/**
 * How long a person waits from `mao` to an answer they can use — on a *shipped* bundle, not on the sources.
 *
 * `bench/perf-2026-11-27.py` times `repl` until it prints `/help`, and every startup number since times the painted
 * prompt. Neither is the moment the terminal becomes usable: the prompt is drawn before the boot (plans/03, "the REPL
 * prompt"), so a key typed at it is queued behind the runtime, and the answer to that key is what a person waits for.
 * This bench keeps the three moments apart, on one stopwatch started before the spawn:
 *
 * 1. **first prompt** — the `mao › ` line, the metric the existing startup run reports.
 * 2. **echo** — the line editor echoed the whole queued command back, so the boot is taking keys.
 * 3. **result** — the REPL printed the one answer only this read can produce: the row of a thread seeded with a marker
 *    title. Nothing else in the session contains that string, so the row is the verified result and not a banner that
 *    merely looks like one.
 *
 * The harness queues the read *before* the prompt exists: the keys wait in the pty until the line editor reads them, so a
 * sample is prompt → answered queued read, not a person typing twice.
 *
 * Two cells, and the difference between them is the whole point:
 *
 * - `local`: `MAOCODE_SHARED_SERVER=off`. The terminal boots its own runtime behind the prompt.
 * - `ready`: a daemon is started and answering `server.info` *before* the terminal starts, which runs under
 *   `MAOCODE_SHARED_SERVER=attach`. A `ready` sample whose terminal never showed up as a session on that daemon is
 *   refused rather than reported: it would be a `local` boot under the other name.
 *
 * Build the artifact once, in a temporary directory:
 *
 *     node apps/cli/build.ts --no-web --out-dir /tmp/rfo
 *
 * then, on a scratch home and project (nothing here touches the owner's `~/.maocode` or its daemon):
 *
 *     MAOCODE_HOME=/tmp/rfo/home node apps/cli/bench/repl-first-operation.ts \
 *       --mao /tmp/rfo/mao.mjs --project /tmp/rfo/project --runs 5
 *
 * A run seeds one marker thread, then each sample starts its daemon when its mode needs one, times the queued
 * `/threads` read and kills what it started. No wall-clock assertion lives here or in the test: the numbers are written
 * down, and the test checks that the three milestones arrive in order and that the marker was read in both modes.
 */
import { Result, Schema } from 'effect'

/** The prompt the REPL draws before its runtime exists (`repl-loop.ts`, `commands/repl.ts`). */
const promptText = 'mao › '

/** What the line editor redraws on every key: `\r`, erase, then the prompt and the buffer. */
const promptMarker = '› '

/**
 * One sample's workload. The typed line is a documented read (`/help` lists it) that carries no marker of its own: a
 * command whose text held the marker would make its own echo indistinguishable from its answer, which is the confusion
 * this parser exists to refuse.
 */
export interface Workload {
  readonly prompt: string
  readonly typed: string
  /** The seeded thread's title: the one string only a `threads.list` answer prints. */
  readonly marker: string
}

export const workloadOf = (marker: string): Workload => ({ prompt: promptText, typed: '/threads', marker })

/** One chunk the terminal printed, at the moment it arrived, in milliseconds since the CLI was spawned. */
export interface Frame {
  readonly atMs: number
  readonly text: string
}

/** One complete line of the session, at the moment its last chunk arrived. */
export interface Line {
  readonly atMs: number
  readonly text: string
}

const esc = String.fromCharCode(27)
const bell = String.fromCharCode(7)

/**
 * The cursor controls the line editor writes — CSI (`ESC [ … final byte`) and OSC (`ESC ] … BEL`) — built from code
 * points so this source carries no control character of its own.
 */
const escapeSequence = new RegExp(`${esc}\\[[0-9;?]*[A-Za-z]|${esc}\\][^${bell}${esc}]*(?:${bell}|${esc}\\\\)`, 'gu')

/** A chunk as a reader sees it: the cursor controls the line editor writes are not text. */
export const plain = (text: string): string => text.replace(escapeSequence, '')

/**
 * The session as lines. The editor redraws its prompt with `\r`, so a carriage return ends a line exactly as a newline
 * does; a chunk that ends mid-line carries the rest into the next one, which is why a half-drawn redraw is never read as
 * a line of its own.
 */
export const linesOf = (frames: ReadonlyArray<Frame>): ReadonlyArray<Line> => {
  const lines: Array<Line> = []
  let pending = ''
  let lastAtMs = 0
  for (const frame of frames) {
    lastAtMs = frame.atMs
    const pieces = plain(`${pending}${frame.text}`).split(/\r\n|\r|\n/u)
    pending = pieces.pop() ?? ''
    for (const text of pieces) lines.push({ atMs: frame.atMs, text })
  }
  if (pending.length > 0) lines.push({ atMs: lastAtMs, text: pending })
  return lines
}

/** The three moments of one session. `null` is a milestone that never happened — an incomplete sample, not a zero. */
export interface Milestones {
  /** The painted prompt: the number the existing startup run reports, kept separate on purpose. */
  readonly promptMs: number | null
  /** The whole queued command echoed back: the boot takes keys. */
  readonly echoMs: number | null
  /** The answer the queued read produced: the milestone a person would call "usable". */
  readonly resultMs: number | null
}

/**
 * The milestones one recorded session reached. An answer is a line the REPL *printed*: the echo of a command that names
 * the marker itself is a prompt line, so it can never count as the result — that conflation is the failure this parser
 * has to rule out, and a frame set with only a prompt and an echo stays incomplete whatever marker it carries.
 */
export const milestonesOf = (frames: ReadonlyArray<Frame>, workload: Workload): Milestones => {
  // The prompt is on screen as soon as its bytes arrive, terminated or not: a person reads it, so the frame that carries
  // it is the milestone. The two later milestones need a complete line, which is `linesOf`'s job.
  let seen = ''
  const promptFrame = frames.find(frame => {
    seen += plain(frame.text)
    return seen.includes(workload.prompt)
  })
  const promptMs = promptFrame?.atMs ?? null
  const lines = linesOf(frames)
  const echo = lines.find(line => {
    const at = line.text.lastIndexOf(promptMarker)
    return at !== -1 && line.text.slice(at + promptMarker.length).trimEnd() === workload.typed
  })
  const echoMs = echo?.atMs ?? null
  // Before the echo there is no queued command to answer, so a marker printed earlier belongs to something else.
  const result =
    echoMs === null ? undefined : lines.find(line => line.atMs >= echoMs && !line.text.includes(promptMarker) && line.text.includes(workload.marker))
  return { promptMs, echoMs, resultMs: result?.atMs ?? null }
}

/** Which installation a cell measures. `local` boots its own runtime behind the prompt; `ready` attaches to a daemon. */
export const modes = ['local', 'ready'] as const
type Mode = (typeof modes)[number]

export interface BenchPlan {
  /** The shipped entry the terminal runs: `mao.mjs` behind `--node`, or an executable when the build emits one. */
  readonly mao: string
  /** The interpreter the artifact needs: `mao.mjs` is a bundle a runtime starts. */
  readonly node: string
  /** The directory both cells run in: one project, so the two rows read the same seeded thread. */
  readonly project: string
  /** Samples per mode. */
  readonly runs: number
  readonly modes: ReadonlyArray<Mode>
  /** The seeded thread's title; the default keeps two runs in one home apart. */
  readonly marker: string
}

class BenchRefusal extends Schema.TaggedError<BenchRefusal>()('BenchRefusal', {
  message: Schema.String,
  hint: Schema.String,
}) {}
export type Refusal = BenchRefusal

const usage =
  'node apps/cli/bench/repl-first-operation.ts --mao <mao.mjs> --project <dir> [--runs <samples>] [--modes local,ready] [--marker <title>] [--node <runtime>]'

const refused = (message: string) =>
  new BenchRefusal({
    message,
    hint: `Build the artifact with the recipe at the top of this file and name a scratch project: ${usage}`,
  })

/** The flag's value, or a refusal when it is missing or repeated: two artifacts would measure neither. */
const valueOf = (argv: ReadonlyArray<string>, flag: string): Result.Result<string, Refusal> => {
  const indexes = argv.flatMap((arg, index) => (arg === flag ? [index] : []))
  if (indexes.length === 0) return Result.fail(refused(`${flag} is required`))
  if (indexes.length > 1) return Result.fail(refused(`${flag} was passed ${indexes.length} times`))
  const value = argv[(indexes[0] ?? 0) + 1]
  if (value === undefined || value.startsWith('--')) return Result.fail(refused(`${flag} needs a value`))
  return Result.succeed(value)
}

const knownFlags = new Set(['--mao', '--project', '--runs', '--modes', '--marker', '--node'])

const modeOf = (word: string): Mode | undefined => modes.find(mode => mode === word)

/**
 * The argv a report is reproducible from, or the one sentence that says what is missing. Unknown flags are refused
 * rather than ignored: a typo would otherwise measure the default plan and be written down as what was asked for.
 */
export const parsePlan = (argv: ReadonlyArray<string>, node: string): Result.Result<BenchPlan, Refusal> =>
  Result.gen(function* () {
    const unknown = argv.filter((arg, index) => arg.startsWith('--') && !knownFlags.has(arg) && !argv[index - 1]?.startsWith('--'))
    const firstUnknown = unknown[0]
    if (firstUnknown !== undefined) return yield* Result.fail(refused(`${firstUnknown} is not a flag of this bench`))
    const mao = yield* valueOf(argv, '--mao')
    const project = yield* valueOf(argv, '--project')
    const runsFlag = argv.indexOf('--runs')
    const rawRuns = runsFlag === -1 ? undefined : argv[runsFlag + 1]
    if (runsFlag !== -1 && rawRuns === undefined) return yield* Result.fail(refused('--runs needs a sample count'))
    const runs = rawRuns === undefined ? 5 : Number(rawRuns)
    if (!Number.isInteger(runs) || runs < 1)
      return yield* Result.fail(
        new BenchRefusal({
          message: `--runs must be a whole number of samples, not ${String(rawRuns)}`,
          hint: `Pass --runs 5 for five samples per mode: ${usage}`,
        }),
      )
    const modesFlag = argv.indexOf('--modes')
    const rawModes = modesFlag === -1 ? undefined : argv[modesFlag + 1]
    const named = rawModes === undefined ? [...modes] : rawModes.split(',')
    const resolved: Array<Mode> = []
    for (const word of named) {
      const mode = modeOf(word)
      if (mode === undefined)
        return yield* Result.fail(
          new BenchRefusal({
            message: `--modes names ${JSON.stringify(word)}, which is not a mode of this bench`,
            hint: `A mode is one of ${modes.join(', ')}: local boots its own runtime, ready attaches to a started daemon: ${usage}`,
          }),
        )
      resolved.push(mode)
    }
    const markerFlag = argv.indexOf('--marker')
    const rawMarker = markerFlag === -1 ? undefined : argv[markerFlag + 1]
    const runtimeFlag = argv.indexOf('--node')
    const runtime = runtimeFlag === -1 ? node : (argv[runtimeFlag + 1] ?? node)
    return {
      mao,
      node: runtime,
      project,
      runs,
      modes: resolved,
      marker: rawMarker ?? `j25-marker-${Date.now().toString(36)}`,
    } satisfies BenchPlan
  })

/** What one sample measures. Times are milliseconds from the spawn of the terminal, not from the prompt. */
export interface Sample {
  readonly mode: Mode
  readonly promptMs: number
  readonly echoMs: number
  readonly resultMs: number
  /** Live sessions on the daemon the sample attached to: `0` for `local`, which has none to attach to. */
  readonly sessions: number
}

const percentile = (samples: ReadonlyArray<number>, q: number): number => {
  const sorted = [...samples].toSorted((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN
}

export interface Row {
  readonly mode: Mode
  readonly samples: number
  /** Time to the painted prompt, kept as its own metric. */
  readonly promptP50: number
  readonly promptP90: number
  /** Prompt → the answer to the queued read: the number this bench exists for. */
  readonly resultP50: number
  readonly resultP90: number
}

/** One row per mode, the prompt→result column measured from the prompt: the two metrics stay separate. */
export const rowsOf = (samples: ReadonlyArray<Sample>): ReadonlyArray<Row> =>
  modes.flatMap(mode => {
    const measured = samples.filter(sample => sample.mode === mode)
    if (measured.length === 0) return []
    const column = (pick: (sample: Sample) => number, q: number) => percentile(measured.map(pick), q)
    return [
      {
        mode,
        samples: measured.length,
        promptP50: column(sample => sample.promptMs, 0.5),
        promptP90: column(sample => sample.promptMs, 0.9),
        resultP50: column(sample => sample.resultMs - sample.promptMs, 0.5),
        resultP90: column(sample => sample.resultMs - sample.promptMs, 0.9),
      },
    ]
  })

const cell = (value: string, width: number, align: 'left' | 'right' = 'left') => (align === 'left' ? value.padEnd(width) : value.padStart(width))

/** The report as one plain table: the numbers a reader copies into `repl-first-operation.md`. */
export const table = (rows: ReadonlyArray<Row>): string => {
  const header = [
    cell('mode', 6),
    cell('n', 3, 'right'),
    cell('prompt p50 ms', 13, 'right'),
    cell('prompt p90 ms', 13, 'right'),
    cell('prompt→result p50 ms', 20, 'right'),
    cell('prompt→result p90 ms', 20, 'right'),
  ].join('  ')
  const body = rows.map(row =>
    [
      cell(row.mode, 6),
      cell(String(row.samples), 3, 'right'),
      cell(row.promptP50.toFixed(1), 13, 'right'),
      cell(row.promptP90.toFixed(1), 13, 'right'),
      cell(row.resultP50.toFixed(1), 20, 'right'),
      cell(row.resultP90.toFixed(1), 20, 'right'),
    ].join('  '),
  )
  return [header, ...body].join('\n')
}
