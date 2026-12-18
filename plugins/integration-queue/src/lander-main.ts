import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Runtime, Schema, Stdio } from 'effect'
import { LanderTestLog } from './lander-test-log.ts'

/**
 * `node plugins/integration-queue/src/lander-main.ts <command> <log>...`, run by `land-git.sh` on the lander
 * (one-landing-path P16, the lander's TypeScript port):
 *
 *   failing-ids <log>      the failing test ids, one per line, sorted
 *   ran-files <log>...     the test files the logs ran, one per line, sorted; a missing log adds nothing
 *   complete <log>         exit 0 when vitest printed its summary, else 1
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

const printLines = (lines: ReadonlyArray<string>) => (lines.length === 0 ? Effect.void : Console.log(lines.join('\n')))

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const [command, ...logs] = args
  const first = logs[0]
  if (first === undefined) {
    return yield* new LanderUsage({ message: 'usage: lander-main.ts failing-ids|ran-files|complete <log>...', hint: 'Run it as land-git.sh does.' })
  }
  if (command === 'failing-ids') return yield* printLines(LanderTestLog.failingIds(yield* readLog(first)))
  if (command === 'ran-files') return yield* printLines(LanderTestLog.ranFiles((yield* Effect.forEach(logs, readLog)).join('\n')))
  if (command !== 'complete')
    return yield* new LanderUsage({ message: `unknown command ${command ?? ''} (failing-ids, ran-files, complete)`, hint: 'Run it as land-git.sh does.' })
  if (LanderTestLog.complete(yield* readLog(first))) return

  return yield* new LanderIncomplete({ log: first, hint: 'Rerun the vitest step: the log ends before its Test Files summary.' })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
