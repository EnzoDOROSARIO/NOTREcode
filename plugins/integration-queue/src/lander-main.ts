import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Runtime, Schema, Stdio } from 'effect'
import { LanderKnownReds } from './lander-known-reds.ts'
import { LanderRefusal } from './lander-refusal.ts'
import { LanderTestLog } from './lander-test-log.ts'

/**
 * `node plugins/integration-queue/src/lander-main.ts <command> <log>...`, run by `land-git.sh` on the lander
 * (one-landing-path P16, the lander's TypeScript port):
 *
 *   failing-ids <log>      the failing test ids, one per line, sorted
 *   ran-files <log>...     the test files the logs ran, one per line, sorted; a missing log adds nothing
 *   complete <log>         exit 0 when vitest printed its summary, else 1
 *   kr-drop-passed <known reds> <log>...
 *                          drop the known reds whose file ran in the logs without that test failing; no file, no change
 *   repro <gate> <gates dir> <reds> <max workers> <sha> [<test file>...]
 *                          `<sha> <command>` that reruns each red step after an install, or nothing
 *   log-tail <gate> <gates dir> <reds>
 *                          the last 40 lines of the red steps' logs, colors stripped
 *   kr-reds <known reds>   the red ids whose test file still exists (relative to the working directory), one per line
 */

/** A command line this tool cannot read: exit 64, as the shell's usage errors. */
class LanderUsage extends Schema.TaggedError<LanderUsage>()('LanderUsage', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 64
}
/** A log vitest did not finish: exit 1 with nothing printed, as `grep -q` answers. */
class LanderIncomplete extends Schema.TaggedError<LanderIncomplete>()('LanderIncomplete', { log: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

const readLog = Effect.fn('lander log read')(function* (log: string) {
  const fs = yield* FileSystem.FileSystem

  return yield* fs.readFileString(log).pipe(Effect.orElseSucceed(() => ''))
})

const dropPassed = Effect.fn('lander known reds drop')(function* (input: { readonly file: string; readonly logs: ReadonlyArray<string> }) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(input.file))) return
  const logs = yield* Effect.forEach(input.logs, readLog)
  const knownReds = yield* fs.readFileString(input.file)
  const next = LanderKnownReds.dropPassed({ knownReds, ranFiles: LanderTestLog.ranFiles(logs.join('\n')), failingIds: logs.flatMap(LanderTestLog.failingIds) })
  if (next === knownReds) return
  yield* fs.writeFileString(`${input.file}.tmp`, next)
  yield* fs.rename(`${input.file}.tmp`, input.file)
})

const carriedReds = Effect.fn('lander known reds read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem

  return yield* Effect.filter(LanderKnownReds.redIds(yield* readLog(file)), id => fs.exists(LanderKnownReds.fileOf(id)).pipe(Effect.orElseSucceed(() => false)))
})

const readStepLog = Effect.fn('lander step log read')(function* (input: { readonly gates: string; readonly step: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(input.gates, `${input.step}.log`)

  return (yield* fs.exists(file)) ? yield* readLog(file) : undefined
})

const reproCommand = Effect.fn('lander repro build')(function* (input: {
  readonly gate: string
  readonly gates: string
  readonly reds: string
  readonly maxWorkers: number
  readonly sha: string
  readonly tests: ReadonlyArray<string>
}) {
  const commands = yield* Effect.forEach(LanderRefusal.redSteps(input), step =>
    readStepLog({ gates: input.gates, step }).pipe(
      Effect.map(log => LanderRefusal.stepCommand({ step, log: log ?? '', tests: input.tests, maxWorkers: input.maxWorkers }) ?? []),
    ),
  )

  return LanderRefusal.repro({ sha: input.sha, commands: commands.flat() })
})

const logTail = Effect.fn('lander log tail')(function* (input: { readonly gate: string; readonly gates: string; readonly reds: string }) {
  const logs = yield* Effect.forEach(LanderRefusal.redSteps(input), step => readStepLog({ gates: input.gates, step }).pipe(Effect.map(log => ({ step, log }))))

  return LanderRefusal.logTail({ logs })
})

const printLines = (lines: ReadonlyArray<string>) => (lines.length === 0 ? Effect.void : Console.log(lines.join('\n')))

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const [command, ...logs] = args
  const first = logs[0]
  if (first === undefined) {
    return yield* new LanderUsage({
      message:
        'usage: lander-main.ts failing-ids|ran-files|complete <log>... | kr-drop-passed <known reds> <log>... | kr-reds <known reds> | repro … | log-tail …',
      hint: 'Run it as land-git.sh does.',
    })
  }
  if (command === 'repro') {
    const [gates = '', reds = '', workers = '', sha = '', ...tests] = logs.slice(1)
    const maxWorkers = Number.parseInt(workers, 10)
    if (gates === '' || sha === '' || !Number.isInteger(maxWorkers))
      return yield* new LanderUsage({
        message: 'usage: lander-main.ts repro <gate> <gates dir> <reds> <max workers> <sha> [<test file>...]',
        hint: 'Run it as land-git.sh does.',
      })
    const repro = yield* reproCommand({ gate: first, gates, reds, maxWorkers, sha, tests: tests.filter(test => test !== '') })

    return yield* printLines(repro === undefined ? [] : [repro])
  }
  if (command === 'log-tail') {
    const [gates = '', reds = ''] = logs.slice(1)
    if (gates === '')
      return yield* new LanderUsage({ message: 'usage: lander-main.ts log-tail <gate> <gates dir> <reds>', hint: 'Run it as land-git.sh does.' })
    const tail = yield* logTail({ gate: first, gates, reds })

    return yield* printLines(tail === '' ? [] : [tail])
  }
  if (command === 'kr-drop-passed') return yield* dropPassed({ file: first, logs: logs.slice(1) })
  if (command === 'kr-reds') return yield* printLines(yield* carriedReds(first))
  if (command === 'failing-ids') return yield* printLines(LanderTestLog.failingIds(yield* readLog(first)))
  if (command === 'ran-files') return yield* printLines(LanderTestLog.ranFiles((yield* Effect.forEach(logs, readLog)).join('\n')))
  if (command !== 'complete')
    return yield* new LanderUsage({
      message: `unknown command ${command ?? ''} (failing-ids, ran-files, complete, kr-drop-passed, kr-reds, repro, log-tail)`,
      hint: 'Run it as land-git.sh does.',
    })
  if (LanderTestLog.complete(yield* readLog(first))) return

  return yield* new LanderIncomplete({ log: first, hint: 'Rerun the vitest step: the log ends before its Test Files summary.' })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
