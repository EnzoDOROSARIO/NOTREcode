import { Host } from '@notrecode/host'
import { Effect, Path } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * The kinds whose generations have a scope to drain: an isolated TypeScript child per generation, a Lua VM, a WASM module,
 * a stdio process. A hot TypeScript file (`ts`) is left out on purpose — Node never unloads an ES module, so plans/17 LH4
 * keeps it as the 474 KiB contrast the others are measured against, not as a bound anything could hold.
 */
const reloadKinds = ['isolated', 'lua', 'wasm', 'stdio'] as const

/** How many reloads each kind is measured over: enough for a leaked generation to stand out of the noise, and what the row records. */
const reloads = 100

/**
 * plans/17 LH4 measured 29–144 KiB retained per reload (isolated TS 72) against 474 KiB for a hot TS file, one run per
 * kind. The bound is the worst measured kind with room for the noise of a 256 KiB payload per generation, and well under
 * the hot-file number: a generation that is not released costs multiples of it, which is what this must catch.
 */
const boundKib = 256

/** One line of `verification/bench/reload-rss.ts`'s report, read back: what the run measured. */
export interface Reading {
  readonly kind: string
  readonly reloads: number
  readonly beforeMb: number
  readonly afterMb: number
  /** Heap + external per reload, in KiB; negative when the generations released memory over the run. */
  readonly kibPerReload: number
}

/** A reading and its verdict, with the one line a report or a failure quotes. */
export interface Verdict extends Reading {
  readonly over: boolean
  readonly line: string
}

/**
 * The bench's report line, verbatim from `packages/language-host/bench/reload-rss.ts` (measured 2026-11-30 on the Linux
 * box: `[12:12:54.658] INFO (#1): lua: 100 reloads, heap+external 52.6 -> 67.5 MB (153 KiB per reload), RSS 141 -> 153 MB`):
 * Effect puts the logger's own prefix in front of it, so the line is matched wherever it sits, not at the output's start.
 */
const reportLine = /^(?:.*?: )?([A-Za-z][\w-]*): (\d+) reloads, heap\+external ([\d.-]+) -> ([\d.-]+) MB \((-?\d+) KiB per reload\)/mu

/**
 * plans/17 LH4: a polyglot or isolated plugin generation lives in its generation's scope, so a reload must release it —
 * the row measured 29–144 KiB retained per reload, against 474 KiB for a hot TypeScript file Node can never unload. That
 * was one run per kind, on demand, and nothing held it: this is the bound, judged from the bench's own line, so a
 * generation kept alive after its drain shows up as a rate instead of a memory chart nobody re-reads.
 *
 * Measured green on the Linux box, 2026-11-30, 100 reloads each: isolated 33, lua 153, wasm 29, stdio 42 KiB per reload.
 * Holding the retired generations in a module-level array (the `keep-generation` mutation) turns it red on lua alone at
 * 16996 KiB per reload.
 *
 * `reading` and `judge` are the seam the check's test uses: fixture output in, verdict out, no bench run.
 */
export class ReloadRss {
  static readonly kinds = reloadKinds
  static readonly boundKib = boundKib
  static readonly reloads = reloads

  /** The reading the bench logged, or `undefined` when it logged none: a misparse must never look like a zero. */
  static reading(output: string): Reading | undefined {
    const line = reportLine.exec(output)
    if (line === null) return undefined
    return {
      kind: line[1] ?? '',
      reloads: Number(line[2]),
      beforeMb: Number(line[3]),
      afterMb: Number(line[4]),
      kibPerReload: Number(line[5]),
    }
  }

  /** The comparator: the bound is an upper bound, so a rate at it holds and only a rate above it is over. */
  static judge(reading: Reading): Verdict {
    const over = reading.kibPerReload > boundKib
    return {
      ...reading,
      over,
      line: `${reading.kind}: ${reading.beforeMb} -> ${reading.afterMb} MB heap+external over ${reading.reloads} reloads, (${reading.kibPerReload} KiB per reload)${over ? ' (over)' : ''}; the bound is ${boundKib} KiB per reload`,
    }
  }

  /** Every reading over the bound, for a failure message that names the kinds. */
  static misses(verdicts: ReadonlyArray<Verdict>): ReadonlyArray<Verdict> {
    return verdicts.filter(verdict => verdict.over)
  }
}

/** One kind's run of the bench: three times the measured time per kind, which a loaded machine can stretch. */
const kindTimeoutMs = 300_000

/**
 * plans/17 LH4 as a periodic check: 100 reloads of each kind whose generation drains, the bench's retention rate per
 * reload compared with a 256 KiB bound. A kind that fails to print its line, or that reports fewer reloads than asked,
 * fails: both mean the measurement this check depends on did not happen.
 *
 * The four runs are sequential and took 74 s together on the Linux box (2026-11-30): the runner's default 300 s bound holds
 * them, and `kindTimeoutMs` leaves room for a loaded machine.
 */
export const languageHostReloadRss: Check = {
  id: 'language-host/reload-rss',
  title: 'An isolated, Lua, WASM or stdio plugin generation releases its memory on drain (bound 256 KiB per reload)',
  cost: 'machine',
  slow: true,
  ledger: 'LH4',
  requires: {
    platforms: ['darwin', 'linux'],
    binaries: ['python3'],
    note: 'four runs of 100 reloads with a 256 KiB payload each (measured 74 s in one run on the Linux box, 2026-11-30); the stdio kind runs the Python example, and the bench needs a real Node runtime for `--expose-gc`',
  },
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const node = (yield* Host).execPath
      const bench = path.join(context.repoRoot, 'packages', 'language-host', 'bench', 'reload-rss.ts')
      const verdicts: Array<Verdict> = []
      for (const kind of ReloadRss.kinds) {
        const measured = yield* Commands.run({
          command: node,
          args: ['--expose-gc', bench, kind, String(ReloadRss.reloads)],
          cwd: context.repoRoot,
          timeoutMs: kindTimeoutMs,
        })
        const reading = ReloadRss.reading(`${measured.stdout}\n${measured.stderr}`)
        if (reading === undefined)
          return yield* new CheckFailure({
            message: `the ${kind} run printed no retention line (it exited ${measured.exitCode})`,
            hint: `Run \`node --expose-gc packages/language-host/bench/reload-rss.ts ${kind} 10\` by hand; the bench dies before its report when the example it loads is missing.`,
            evidence: Checks.tail(measured.stdout, measured.stderr),
          })
        yield* Checks.requireThat(
          reading.reloads === ReloadRss.reloads,
          `the ${kind} run reported ${reading.reloads} reloads, not the ${ReloadRss.reloads} this check asked for`,
          Checks.tail(measured.stdout, measured.stderr),
        )
        verdicts.push(ReloadRss.judge(reading))
      }
      const lines = verdicts.map(verdict => verdict.line).join('\n')
      const misses = ReloadRss.misses(verdicts)
      if (misses.length > 0)
        return yield* new CheckFailure({
          message: `${misses.length} kind(s) kept more than ${ReloadRss.boundKib} KiB per reload: ${misses.map(verdict => `${verdict.kind} at ${verdict.kibPerReload} KiB`).join(', ')}`,
          hint: 'Find what a generation holds after its drain: a module-level registry of retired generations, a parent still holding the child, or a scope that is never closed. Run `node --expose-gc packages/language-host/bench/reload-rss.ts <kind> 100` by hand and compare the two numbers.',
          evidence: lines,
        })

      return Checks.passed(
        `${verdicts.length} kind(s) released their generation on drain, worst ${Math.max(...verdicts.map(verdict => verdict.kibPerReload))} KiB per reload against a bound of ${ReloadRss.boundKib} KiB`,
        lines,
      )
    }),
}
