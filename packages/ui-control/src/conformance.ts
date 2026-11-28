import { Clock, Deferred, Effect, Equal, Fiber, Schema } from 'effect'
import { type UiCaller, UiCommandRefused } from './command.ts'
import type { UiCommandRecord } from './command-log.ts'
import type { UiController, UiRunResult } from './controller.ts'
import { uiSnapshotFindings, type UiSnapshot } from './snapshot.ts'

/**
 * The conformance kit every controller passes: the web adapter, the TUI adapter, the in-memory reference and any fake a
 * Playwright test or a scene viewer brings. One list of checks, so "the web UI and the TUI are driven the same way" is a
 * test result instead of a claim, and a new adapter finds out what it is missing from the check it fails.
 */

const humanCaller: UiCaller = { _tag: 'human' }
const agentCaller: UiCaller = { _tag: 'agent', name: 'ui-control-conformance' }

/** One command the kit drives: the input its Schema accepts, what that Schema decodes it to, and a value it refuses. */
export interface UiCommandFixture {
  readonly id: string
  readonly input: Schema.Json
  /** What `input` decodes to. Differs from it wherever the Schema normalizes, which is how the kit proves decoding ran. */
  readonly decoded: Schema.Json
  /** A value the command's Schema refuses. */
  readonly rejected: Schema.Json
}

/** The two signals a fixture wires into its controller, so the kit can watch `settled()` wait on real work. */
export interface UiControllerSignals {
  /** The slow command's work succeeded this once it started. */
  readonly started: Deferred.Deferred<void>
  /** The slow command's work awaits this; completing it finishes the work. */
  readonly gate: Deferred.Deferred<void>
}

/**
 * What the kit needs from a controller it has never seen. `make` builds a fresh one per check and wires `signals` into the
 * commands it names; nothing else about the surface is assumed -- a web app, a TUI and a fake all describe themselves this
 * way.
 */
export interface UiControllerFixture {
  readonly name: string
  readonly make: (signals: UiControllerSignals) => Effect.Effect<UiController>
  /** Any caller may run it, it names affected paths, and it changes the frame. */
  readonly open: UiCommandFixture
  /** A human command: refused for an agent caller, permitted for a person. */
  readonly human: UiCommandFixture
  /** Refused by its own `when` on the frame the controller boots on. */
  readonly guarded: UiCommandFixture
  /** Its work signals `started`, then waits for `gate`: what lets the kit watch `settled()` wait on work. */
  readonly slow: UiCommandFixture
  /** An id no controller offers; the kit makes one up when absent. */
  readonly unknownId?: string | undefined
}

export class UiConformanceFailure extends Schema.TaggedError<UiConformanceFailure>()('UiConformanceFailure', {
  check: Schema.String,
  controller: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

export interface UiConformanceCheck {
  readonly name: string
  readonly run: Effect.Effect<void, UiConformanceFailure>
}

const failure = (controller: string, check: string, message: string, hint: string) => new UiConformanceFailure({ check, controller, message, hint })

const expect = (controller: string, check: string, condition: boolean, message: string, hint: string) =>
  condition ? Effect.void : Effect.fail(failure(controller, check, message, hint))

const withController = (
  fixture: UiControllerFixture,
  check: string,
  body: (controller: UiController, signals: UiControllerSignals) => Effect.Effect<void, UiConformanceFailure>,
): Effect.Effect<void, UiConformanceFailure> =>
  Effect.gen(function* () {
    const signals: UiControllerSignals = { started: yield* Deferred.make<void>(), gate: yield* Deferred.make<void>() }
    const controller = yield* fixture.make(signals)
    yield* body(controller, signals)
  })

/**
 * The result of a call the fixture says is permitted, or a failure naming the refusal that stopped it: the other half of
 * `refusalOf`, so a check that must see a command apply cannot pass by swallowing the error.
 */
const accepted = (
  call: Effect.Effect<UiRunResult, UiCommandRefused>,
  controller: string,
  check: string,
  what: string,
): Effect.Effect<UiRunResult, UiConformanceFailure> =>
  call.pipe(
    Effect.catchTag('UiCommandRefused', (refusal: UiCommandRefused) =>
      Effect.fail(failure(controller, check, `${what} was refused with \`${refusal.code}\`: ${refusal.message}`, refusal.hint)),
    ),
  )

/**
 * The refusal a call must produce, or a failure saying the controller accepted what it must refuse. Every check below reads
 * the refusal's code, so a controller that refuses for the wrong reason fails with the code it used instead.
 */
const refusalOf = (call: Effect.Effect<unknown, UiCommandRefused>, controller: string, check: string): Effect.Effect<UiCommandRefused, UiConformanceFailure> =>
  call.pipe(
    Effect.map((): UiCommandRefused | undefined => undefined),
    Effect.catchTag('UiCommandRefused', (refusal: UiCommandRefused) => Effect.succeed<UiCommandRefused | undefined>(refusal)),
    Effect.flatMap(refusal =>
      refusal === undefined
        ? Effect.fail(
            failure(
              controller,
              check,
              'the controller accepted a call it must refuse',
              'Fail it with a `UiCommandRefused` that names the code, the command, the caller and the next step.',
            ),
          )
        : Effect.succeed(refusal),
    ),
  )

/** The last record in the log, or a failure saying the log is empty when the call should have left one. */ const lastRecord = (
  controller: UiController,
  controllerName: string,
  check: string,
): Effect.Effect<UiCommandRecord, UiConformanceFailure> =>
  Effect.gen(function* () {
    const records = yield* controller.records()
    const last = records[records.length - 1]
    if (last === undefined)
      return yield* Effect.fail(failure(controllerName, check, 'the log is empty after a call', 'Record every call, a refused one included.'))
    return last
  })

const listsCommands = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = 'lists its commands with authority, preconditions and affected paths'
  return {
    name: check,
    run: withController(fixture, check, controller =>
      Effect.gen(function* () {
        const commands = controller.commands()
        const snapshot = yield* controller.snapshot()
        const problems: Array<string> = []
        const seen = new Set<string>()
        for (const command of commands) {
          if (seen.has(command.id)) problems.push(`\`${command.id}\` is listed twice`)
          seen.add(command.id)
          if (command.affects.length === 0) problems.push(`\`${command.id}\` names no affected path`)
        }
        for (const id of [fixture.open.id, fixture.human.id, fixture.guarded.id, fixture.slow.id])
          if (!seen.has(id)) problems.push(`\`${id}\` is missing from commands()`)
        if (commands.find(command => command.id === fixture.human.id)?.authority !== 'human')
          problems.push(`\`${fixture.human.id}\` does not declare the human authority`)
        if (commands.find(command => command.id === fixture.guarded.id)?.allows(snapshot) !== false)
          problems.push(`\`${fixture.guarded.id}\` allows the frame the controller boots on, so a precondition refusal is untestable`)
        if (commands.find(command => command.id === fixture.open.id)?.allows(snapshot) !== true)
          problems.push(`\`${fixture.open.id}\` refuses the frame the controller boots on, so nothing can be driven`)
        yield* expect(
          fixture.name,
          check,
          problems.length === 0,
          problems.join('; '),
          'Declare each command with `defineUiCommand` and list it from `commands()`; the kit reads authority, `when` and `affects` from that declaration.',
        )
      }),
    ),
  }
}

const publishesFrame = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = 'publishes a frame the snapshot contract accepts'
  return {
    name: check,
    run: withController(fixture, check, controller =>
      Effect.gen(function* () {
        const snapshot: UiSnapshot = yield* controller.snapshot()
        const findings = uiSnapshotFindings(snapshot)
        yield* expect(
          fixture.name,
          check,
          findings.length === 0,
          findings.join('; '),
          'Build the frame from `UiSnapshot` and check it with `uiSnapshotFindings` before publishing it.',
        )
      }),
    ),
  }
}

const refusesUnknown = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = 'refuses an unknown id and leaves the frame alone'
  const id = fixture.unknownId ?? 'ui-control.conformance-unknown'
  return {
    name: check,
    run: withController(fixture, check, controller =>
      Effect.gen(function* () {
        const before = yield* controller.snapshot()
        const refusal = yield* refusalOf(controller.run(id, null, humanCaller), fixture.name, check)
        yield* expect(
          fixture.name,
          check,
          refusal.code === 'unknown-command',
          `refused with \`${refusal.code}\` instead of \`unknown-command\``,
          'Use the `unknown-command` code for an id no command declares.',
        )
        yield* expect(
          fixture.name,
          check,
          refusal.message.includes(id),
          `the message does not name \`${id}\``,
          'Name the id that was not found, so a driver can fix its call.',
        )
        yield* expect(fixture.name, check, refusal.hint.trim() !== '', 'the refusal has no hint', 'Say what to do instead: list the ids the surface offers.')
        const after = yield* controller.snapshot()
        yield* expect(
          fixture.name,
          check,
          after.revision === before.revision,
          `the revision moved from ${before.revision} to ${after.revision} on a refused call`,
          'Leave the frame untouched when a call is refused.',
        )
        const record = yield* lastRecord(controller, fixture.name, check)
        yield* expect(
          fixture.name,
          check,
          record.outcome === 'refused' && record.refused === 'unknown-command' && record.revisionBefore === record.revisionAfter,
          `the log entry says \`${record.outcome}\` with revisions ${record.revisionBefore}..${record.revisionAfter}`,
          'Record the refusal with the same revision on both sides.',
        )
      }),
    ),
  }
}

const decodesInput = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = "decodes the input with the command's Schema"
  return {
    name: check,
    run: withController(fixture, check, controller =>
      Effect.gen(function* () {
        const before = yield* controller.snapshot()
        const refusal = yield* refusalOf(controller.run(fixture.open.id, fixture.open.rejected, humanCaller), fixture.name, check)
        yield* expect(
          fixture.name,
          check,
          refusal.code === 'invalid-input',
          `refused an input its Schema rejects with \`${refusal.code}\` instead of \`invalid-input\``,
          "Decode the raw input with the command's Schema and use the `invalid-input` code when it fails.",
        )
        yield* expect(
          fixture.name,
          check,
          refusal.message.trim() !== '',
          'the refusal says nothing about the input',
          'Say what the Schema wanted, from the Schema issue.',
        )
        const after = yield* controller.snapshot()
        yield* expect(
          fixture.name,
          check,
          after.revision === before.revision,
          `an input refused by the Schema moved the revision from ${before.revision} to ${after.revision}`,
          'Refuse before the frame changes.',
        )
        const result = yield* accepted(controller.run(fixture.open.id, fixture.open.input, humanCaller), fixture.name, check, `${fixture.open.id}`)
        yield* expect(
          fixture.name,
          check,
          Equal.equals(result.record.input, fixture.open.decoded),
          `the log holds ${JSON.stringify(result.record.input)} where the Schema decodes to ${JSON.stringify(fixture.open.decoded)}`,
          'Record the decoded input, not the raw value a driver sent: that is what a replay feeds back.',
        )
      }),
    ),
  }
}

const refusesPrecondition = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = 'refuses a command whose precondition is false, and says why'
  return {
    name: check,
    run: withController(fixture, check, controller =>
      Effect.gen(function* () {
        const before = yield* controller.snapshot()
        const refusal = yield* refusalOf(controller.run(fixture.guarded.id, fixture.guarded.input, humanCaller), fixture.name, check)
        yield* expect(
          fixture.name,
          check,
          refusal.code === 'precondition',
          `refused with \`${refusal.code}\` instead of \`precondition\``,
          'Check `when` against the snapshot and use the `precondition` code when it is false.',
        )
        yield* expect(
          fixture.name,
          check,
          refusal.message.includes(fixture.guarded.id),
          `the message does not name \`${fixture.guarded.id}\``,
          'Name the command and the frame it did not apply to.',
        )
        yield* expect(
          fixture.name,
          check,
          refusal.hint.trim() !== '',
          'the refusal gives no next step',
          'Say which state the command needs, or point at `commands()` for what this frame permits.',
        )
        const after = yield* controller.snapshot()
        yield* expect(
          fixture.name,
          check,
          after.revision === before.revision,
          `a precondition refusal moved the revision from ${before.revision} to ${after.revision}`,
          'Check `when` before the frame changes.',
        )
      }),
    ),
  }
}

const refusesAgent = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = 'refuses a human command for an agent caller'
  return {
    name: check,
    run: withController(fixture, check, controller =>
      Effect.gen(function* () {
        const refusal = yield* refusalOf(controller.run(fixture.human.id, fixture.human.input, agentCaller), fixture.name, check)
        yield* expect(
          fixture.name,
          check,
          refusal.code === 'authority',
          `refused an agent with \`${refusal.code}\` instead of \`authority\``,
          "A `human` command refuses a `{ _tag: 'agent' }` caller with the `authority` code.",
        )
        yield* expect(
          fixture.name,
          check,
          refusal.caller._tag === 'agent',
          'the refusal does not name the agent caller',
          'Carry the caller the call arrived with into the refusal.',
        )
        const permitted = yield* accepted(controller.run(fixture.human.id, fixture.human.input, humanCaller), fixture.name, check, `${fixture.human.id}`)
        yield* expect(
          fixture.name,
          check,
          permitted.record.outcome === 'applied',
          'the same command is refused for a person too',
          'Refuse an agent only: the authority is about the caller, not the command.',
        )
      }),
    ),
  }
}

const raisesRevision = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = 'raises the revision on a state change and leaves it alone on a refusal'
  return {
    name: check,
    run: withController(fixture, check, controller =>
      Effect.gen(function* () {
        const opening = yield* controller.snapshot()
        const first = yield* accepted(controller.run(fixture.open.id, fixture.open.input, humanCaller), fixture.name, check, `${fixture.open.id}`)
        const afterFirst = yield* controller.snapshot()
        yield* expect(
          fixture.name,
          check,
          afterFirst.revision > opening.revision && afterFirst.revision === first.record.revisionAfter,
          `the revision went ${opening.revision} -> ${afterFirst.revision} while the call recorded ${first.record.revisionBefore} -> ${first.record.revisionAfter}`,
          'Publish the frame the call reached and record the same revision on both sides.',
        )
        const second = yield* accepted(controller.run(fixture.open.id, fixture.open.input, humanCaller), fixture.name, check, `${fixture.open.id}`)
        yield* expect(
          fixture.name,
          check,
          second.record.revisionAfter > first.record.revisionAfter,
          `a second state change stayed at revision ${second.record.revisionAfter}`,
          'Raise the revision once per applied call: a driver compares revisions to know what it already read.',
        )
        yield* refusalOf(controller.run(fixture.guarded.id, fixture.guarded.input, humanCaller), fixture.name, check)
        const afterRefusal = yield* controller.snapshot()
        yield* expect(
          fixture.name,
          check,
          afterRefusal.revision === second.record.revisionAfter,
          `a refusal moved the revision to ${afterRefusal.revision}`,
          'A refused call leaves the revision where it was.',
        )
      }),
    ),
  }
}

const settlesAsSignal = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = 'settles as a signal: after the work, without waiting on a clock'
  return {
    name: check,
    run: withController(fixture, check, (controller, signals) =>
      Effect.gen(function* () {
        const idleBefore = yield* Clock.currentTimeMillis
        yield* controller.settled()
        const idleAfter = yield* Clock.currentTimeMillis
        yield* expect(
          fixture.name,
          check,
          idleAfter === idleBefore,
          `settled() on an idle controller moved virtual time from ${idleBefore} to ${idleAfter}`,
          'Resolve `settled()` on a signal -- the queue or its deferred -- never on a sleep, a retry loop or a deadline.',
        )
        const result = yield* accepted(controller.run(fixture.open.id, fixture.open.input, humanCaller), fixture.name, check, `${fixture.open.id}`)
        yield* controller.settled()
        const frame = yield* controller.snapshot()
        yield* expect(
          fixture.name,
          check,
          frame.revision === result.snapshot.revision,
          `settled() resolved with the frame at revision ${frame.revision}, before the call reached ${result.snapshot.revision}`,
          'Publish the frame before `settled()` resolves: a driver that awaits it must never read a half-drawn surface.',
        )

        // Work still in flight keeps settled() pending; the signal that finishes the work resolves it.
        const call = yield* accepted(controller.run(fixture.slow.id, fixture.slow.input, humanCaller), fixture.name, check, `${fixture.slow.id}`).pipe(
          Effect.forkChild,
        )
        yield* Deferred.await(signals.started)
        const events: Array<string> = []
        const settledFiber = yield* controller.settled().pipe(Effect.andThen(Effect.sync(() => events.push('settled'))), Effect.forkChild)
        yield* Effect.yieldNow
        yield* Effect.yieldNow
        yield* expect(
          fixture.name,
          check,
          events.length === 0,
          'settled() resolved while the effect a command started was still running',
          'Await the work the command started: settled means the queue is empty, every effect and kernel call is done and the frame is drawn.',
        )
        yield* Deferred.succeed(signals.gate, undefined)
        yield* Fiber.join(call)
        yield* Fiber.join(settledFiber)
        yield* expect(
          fixture.name,
          check,
          events.length === 1,
          'settled() never resolved after the work finished',
          'Resolve `settled()` when the last pending call ends.',
        )

        // The same script on two fresh controllers yields the same log and the same frame: what a replay relies on.
        const script = (each: UiController) =>
          Effect.gen(function* () {
            yield* accepted(each.run(fixture.open.id, fixture.open.input, humanCaller), fixture.name, check, `\`${fixture.open.id}\``)
            // The two refusals belong to the script: a replay reproduces them, so both controllers must record them.
            yield* each.run(fixture.guarded.id, fixture.guarded.input, humanCaller).pipe(Effect.exit)
            yield* each.run(fixture.human.id, fixture.human.input, agentCaller).pipe(Effect.exit)
            yield* each.settled()
            return { records: yield* each.records(), snapshot: yield* each.snapshot() }
          })
        const again = yield* fixture.make({ started: yield* Deferred.make<void>(), gate: yield* Deferred.make<void>() })
        const once = yield* fixture.make({ started: yield* Deferred.make<void>(), gate: yield* Deferred.make<void>() })
        const left = yield* script(once)
        const right = yield* script(again)
        yield* expect(
          fixture.name,
          check,
          JSON.stringify(left) === JSON.stringify(right),
          'two runs of the same script disagree, so a replay cannot reproduce the surface',
          'Keep the frame and the log a pure function of the calls: no wall clock, no random id, no arrival order.',
        )
      }),
    ),
  }
}

const recordsForReplay = (fixture: UiControllerFixture): UiConformanceCheck => {
  const check = 'records one entry per call, in order, for a replay'
  return {
    name: check,
    run: withController(fixture, check, controller =>
      Effect.gen(function* () {
        yield* accepted(controller.run(fixture.open.id, fixture.open.input, humanCaller), fixture.name, check, `${fixture.open.id}`)
        yield* refusalOf(controller.run(fixture.human.id, fixture.human.input, agentCaller), fixture.name, check)
        yield* refusalOf(controller.run(fixture.unknownId ?? 'ui-control.conformance-unknown', null, humanCaller), fixture.name, check)
        const records = yield* controller.records()
        const shape = records.map(record => `${record.seq}:${record.id}:${record.outcome}:${record.refused ?? '-'}`)
        yield* expect(
          fixture.name,
          check,
          records.length === 3 && records.every((record, index) => record.seq === index),
          `the log reads ${shape.join(' | ')}`,
          'Append one record per call, refused ones included, numbered from 0 in the order the calls arrived.',
        )
        const applied = records[0]
        const agentRefusal = records[1]
        const unknownRefusal = records[2]
        yield* expect(
          fixture.name,
          check,
          applied !== undefined && applied.outcome === 'applied' && applied.refused === undefined && Equal.equals(applied.input, fixture.open.decoded),
          'the applied call did not record its decoded input',
          'Record the decoded input and leave `refused` absent on an applied call.',
        )
        yield* expect(
          fixture.name,
          check,
          agentRefusal !== undefined && agentRefusal.caller._tag === 'agent' && agentRefusal.refused === 'authority',
          'the refused agent call is not recorded with its caller and code',
          'Record the caller the call arrived with, and the code the refusal used.',
        )
        yield* expect(
          fixture.name,
          check,
          unknownRefusal !== undefined && unknownRefusal.outcome === 'refused' && unknownRefusal.refused === 'unknown-command',
          'the unknown id is not recorded as a refusal',
          'Record every call, including one no command matches.',
        )
      }),
    ),
  }
}

/**
 * Every check the kit runs. A test lists them by name -- one `it.effect` per check, so a failing adapter names the contract
 * it breaks -- and `runConformance` runs them all in order for a caller that only wants a pass or a failure.
 */
export const conformanceChecks = (fixture: UiControllerFixture): ReadonlyArray<UiConformanceCheck> => [
  listsCommands(fixture),
  publishesFrame(fixture),
  refusesUnknown(fixture),
  decodesInput(fixture),
  refusesPrecondition(fixture),
  refusesAgent(fixture),
  raisesRevision(fixture),
  settlesAsSignal(fixture),
  recordsForReplay(fixture),
]

/** Run every check in order and return the names that passed, or the first failure with its fix. */
export const runConformance = (fixture: UiControllerFixture): Effect.Effect<ReadonlyArray<string>, UiConformanceFailure> =>
  Effect.forEach(conformanceChecks(fixture), check => Effect.as(check.run, check.name))
