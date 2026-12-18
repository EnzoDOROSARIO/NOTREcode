import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Runtime, Schema, Stdio } from 'effect'
import { LanderDerived } from './lander-derived.ts'
import { LanderFlakes } from './lander-flakes.ts'
import { LanderKnownReds } from './lander-known-reds.ts'
import { LanderRefusal } from './lander-refusal.ts'
import { LanderTestLog } from './lander-test-log.ts'
import { LanderTriage } from './lander-triage.ts'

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
 *   kr-for-main <known reds> <main sha> <time>
 *                          start the list over for a new main, carrying the reds whose file still exists
 *   kr-unchecked <known reds> <failing ids>
 *                          the failing ids' files nothing checked on this main, one per line
 *   kr-record <known reds> <record answers>
 *                          mark the files main-check answered green or red checked; print the ones it could not answer
 *   kr-rerun <known reds> <log> <test file>...
 *                          after a finished rerun on main: drop what passed, mark the files checked, add the reds
 *   kr-main-reds <known reds> <record answers>
 *                          the reds main owns: a red whose file main-check ran green is not one
 *   known-flaky <flakes> <gates dir> <gate> <cut day> [<test file>...]
 *                          move `<gate>.new` ids flakes.txt recorded since the cut day to `<gate>.flaky`
 *   triage-new <gates dir> <gate>
 *                          write `<gate>.new`: the `<gate>.failing` ids `reds.main` does not hold
 *   triage-rerun <gates dir> <gate> <rerun exit code>
 *                          read `<gate>-rerun.log`: what failed again stays in `<gate>.new`, the rest goes to `<gate>.flaky`
 *   triage-flakes <gates dir> <gate> <flakes> <time> <line branches>
 *                          append one flakes.txt row per `<gate>.flaky` id
 *   triage-verdict <gates dir> <gate> <strict 0|1>
 *                          print the notes of a gate triage passes; exit 1 when it does not pass
 *   derived-owned <gates dir>
 *                          exit 0 when the only red steps are the generated output derived_fix repairs, else 1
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

/** A test gate triage does not pass: exit 1 with nothing more printed. */
class LanderRefused extends Schema.TaggedError<LanderRefused>()('LanderRefused', { gate: Schema.String, hint: Schema.String }) {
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

const replaceFile = Effect.fn('lander file replace')(function* (input: { readonly file: string; readonly before: string; readonly next: string }) {
  if (input.next === input.before) return
  const fs = yield* FileSystem.FileSystem
  yield* fs.writeFileString(`${input.file}.tmp`, input.next)
  yield* fs.rename(`${input.file}.tmp`, input.file)
})

const readLines = Effect.fn('lander lines read')(function* (file: string) {
  return (yield* readLog(file)).split('\n').filter(line => line !== '')
})

const carriedReds = Effect.fn('lander known reds read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem

  return yield* Effect.filter(LanderKnownReds.redIds(yield* readLog(file)), id => fs.exists(LanderKnownReds.fileOf(id)).pipe(Effect.orElseSucceed(() => false)))
})

const forMain = Effect.fn('lander known reds new main')(function* (input: { readonly file: string; readonly main: string; readonly time: string }) {
  const knownReds = yield* readLog(input.file)
  if (LanderKnownReds.mainOf(knownReds) === input.main) return
  const carried = yield* carriedReds(input.file)
  yield* replaceFile({ file: input.file, before: '', next: LanderKnownReds.forNewMain({ main: input.main, time: input.time, carried }) })
})

const addRows = Effect.fn('lander known reds add')(function* (input: { readonly file: string; readonly rows: ReadonlyArray<string> }) {
  const knownReds = yield* readLog(input.file)
  yield* replaceFile({ file: input.file, before: knownReds, next: LanderKnownReds.addRows({ knownReds, rows: input.rows }) })
})

const record = Effect.fn('lander known reds record')(function* (input: { readonly file: string; readonly answered: string }) {
  const answers = LanderKnownReds.answers(yield* readLog(input.answered))
  yield* addRows({ file: input.file, rows: answers.checked.map(file => `checked ${file}`) })

  return answers.unknown
})

const rerun = Effect.fn('lander known reds rerun')(function* (input: { readonly file: string; readonly log: string; readonly files: ReadonlyArray<string> }) {
  const log = yield* readLog(input.log)
  if (!LanderTestLog.complete(log)) return
  yield* dropPassed({ file: input.file, logs: [input.log] })
  yield* addRows({ file: input.file, rows: [...input.files.map(file => `checked ${file}`), ...LanderTestLog.failingIds(log).map(id => `red ${id}`)] })
})

const knownFlaky = Effect.fn('lander known flakes move')(function* (input: {
  readonly flakes: string
  readonly gates: string
  readonly gate: string
  readonly cut: string
  readonly tests: ReadonlyArray<string>
}) {
  const path = yield* Path.Path
  const known = LanderFlakes.recent({ flakes: yield* readLog(input.flakes), cut: input.cut })
  if (known.length === 0) return
  const newFile = path.join(input.gates, `${input.gate}.new`)
  const flakyFile = path.join(input.gates, `${input.gate}.flaky`)
  const before = yield* readLog(newFile)
  const moved = LanderFlakes.moveKnown({ known, newIds: before.split('\n').filter(line => line !== ''), tests: input.tests })
  if (moved.flaky.length === 0) return
  const flaky = yield* readLog(flakyFile)
  yield* replaceFile({ file: flakyFile, before: flaky, next: `${flaky}${moved.flaky.map(id => `${id}\n`).join('')}` })
  yield* replaceFile({ file: newFile, before, next: moved.newIds.map(id => `${id}\n`).join('') })
})

const gateFile = Effect.fn('lander gate file')(function* (input: { readonly gates: string; readonly name: string }) {
  const path = yield* Path.Path

  return path.join(input.gates, input.name)
})

const writeLines = Effect.fn('lander lines write')(function* (input: { readonly file: string; readonly lines: ReadonlyArray<string> }) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.writeFileString(input.file, input.lines.map(line => `${line}\n`).join(''))
})

const triageNew = Effect.fn('lander triage new reds')(function* (input: { readonly gates: string; readonly gate: string }) {
  const failing = yield* readLines(yield* gateFile({ gates: input.gates, name: `${input.gate}.failing` }))
  const mainReds = yield* readLines(yield* gateFile({ gates: input.gates, name: 'reds.main' }))
  yield* writeLines({ file: yield* gateFile({ gates: input.gates, name: `${input.gate}.new` }), lines: LanderTriage.newReds({ failing, mainReds }) })
})

const triageRerun = Effect.fn('lander triage rerun split')(function* (input: { readonly gates: string; readonly gate: string; readonly rerunCode: number }) {
  const rerunIds = LanderTestLog.failingIds(yield* readLog(yield* gateFile({ gates: input.gates, name: `${input.gate}-rerun.log` })))
  const newFile = yield* gateFile({ gates: input.gates, name: `${input.gate}.new` })
  const split = LanderTriage.afterRerun({ newIds: yield* readLines(newFile), rerunIds, rerunCode: input.rerunCode })
  yield* writeLines({ file: yield* gateFile({ gates: input.gates, name: `${input.gate}.rerun` }), lines: rerunIds })
  yield* writeLines({ file: newFile, lines: split.newIds })
  yield* writeLines({ file: yield* gateFile({ gates: input.gates, name: `${input.gate}.flaky` }), lines: split.flaky })
})

const triageFlakes = Effect.fn('lander triage flakes record')(function* (input: {
  readonly gates: string
  readonly gate: string
  readonly flakes: string
  readonly time: string
  readonly members: string
}) {
  const fs = yield* FileSystem.FileSystem
  const flaky = yield* readLines(yield* gateFile({ gates: input.gates, name: `${input.gate}.flaky` }))
  const rows = LanderTriage.flakeRows({ time: input.time, members: input.members.split(','), flaky })
  if (rows !== '') yield* fs.writeFileString(input.flakes, rows, { flag: 'a' })
})

const triageVerdict = Effect.fn('lander triage verdict')(function* (input: { readonly gates: string; readonly gate: string; readonly strict: boolean }) {
  const fs = yield* FileSystem.FileSystem
  const read = (name: string) => gateFile({ gates: input.gates, name }).pipe(Effect.flatMap(readLines))
  const whereFile = yield* gateFile({ gates: input.gates, name: `${input.gate}.rerunwhere` })
  const rerunWhere = (yield* fs.exists(whereFile)) ? LanderTriage.rerunWhere(yield* readLog(whereFile)) : undefined

  return LanderTriage.verdict({
    gate: input.gate,
    failing: yield* read(`${input.gate}.failing`),
    mainReds: yield* read('reds.main'),
    newIds: yield* read(`${input.gate}.new`),
    flaky: yield* read(`${input.gate}.flaky`),
    strict: input.strict,
    rerunWhere,
  })
})

const derivedOwned = Effect.fn('lander derived owned')(function* (gates: string) {
  const fs = yield* FileSystem.FileSystem
  const rcs = Object.fromEntries(
    yield* Effect.forEach(LanderDerived.steps, step =>
      gateFile({ gates, name: `${step}.rc` }).pipe(
        Effect.flatMap(file => fs.readFileString(file)),
        Effect.map(rc => [step, rc.trim()] as const),
        Effect.orElseSucceed(() => [step, undefined] as const),
      ),
    ),
  )

  return LanderDerived.owned({ rcs, newTests: yield* readLines(yield* gateFile({ gates, name: 'tests.new' })) })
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
  const [second = '', third = '', ...rest] = logs.slice(1)
  if (command === 'kr-for-main') return yield* forMain({ file: first, main: second, time: third })
  if (command === 'kr-unchecked') return yield* printLines(LanderKnownReds.unchecked({ knownReds: yield* readLog(first), ids: yield* readLines(second) }))
  if (command === 'kr-record') return yield* printLines(yield* record({ file: first, answered: second }))
  if (command === 'kr-rerun') return yield* rerun({ file: first, log: second, files: [third, ...rest].filter(file => file !== '') })
  if (command === 'kr-main-reds') {
    const answers = LanderKnownReds.answers(yield* readLog(second))

    return yield* printLines(LanderKnownReds.mainReds({ knownReds: yield* readLog(first), greenFiles: answers.green }))
  }
  if (command === 'known-flaky') return yield* knownFlaky({ flakes: first, gates: second, gate: third, cut: rest[0] ?? '', tests: rest.slice(1) })
  if (command === 'triage-new') return yield* triageNew({ gates: first, gate: second })
  if (command === 'triage-rerun') return yield* triageRerun({ gates: first, gate: second, rerunCode: Number.parseInt(third, 10) || 0 })
  if (command === 'triage-flakes') return yield* triageFlakes({ gates: first, gate: second, flakes: third, time: rest[0] ?? '', members: rest[1] ?? '' })
  if (command === 'triage-verdict') {
    const verdict = yield* triageVerdict({ gates: first, gate: second, strict: third === '1' })
    yield* printLines(verdict.notes)
    if (verdict.pass) return

    return yield* new LanderRefused({ gate: second, hint: 'Fix the new reds the gate names, or quarantine a flaky test.' })
  }
  if (command === 'derived-owned') {
    if (yield* derivedOwned(first)) return

    return yield* new LanderRefused({ gate: 'derived', hint: 'A red step derived_fix does not own refuses the line: fix it.' })
  }
  if (command === 'kr-drop-passed') return yield* dropPassed({ file: first, logs: logs.slice(1) })
  if (command === 'kr-reds') return yield* printLines(yield* carriedReds(first))
  if (command === 'failing-ids') return yield* printLines(LanderTestLog.failingIds(yield* readLog(first)))
  if (command === 'ran-files') return yield* printLines(LanderTestLog.ranFiles((yield* Effect.forEach(logs, readLog)).join('\n')))
  if (command !== 'complete')
    return yield* new LanderUsage({
      message: `unknown command ${command ?? ''} (failing-ids, ran-files, complete, kr-drop-passed, kr-reds, kr-for-main, kr-unchecked, kr-record, kr-rerun, kr-main-reds, known-flaky, triage-new, triage-rerun, triage-flakes, triage-verdict, derived-owned, repro, log-tail)`,
      hint: 'Run it as land-git.sh does.',
    })
  if (LanderTestLog.complete(yield* readLog(first))) return

  return yield* new LanderIncomplete({ log: first, hint: 'Rerun the vitest step: the log ends before its Test Files summary.' })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
