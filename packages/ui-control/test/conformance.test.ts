import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Schema } from 'effect'
import {
  conformanceChecks,
  defineUiCommand,
  makeMemoryUiController,
  runConformance,
  type UiController,
  type UiControllerFixture,
  type UiControllerSignals,
  type UiSnapshot,
  type MemoryUiWork,
} from '../src/index.ts'

/**
 * The kit held to the in-memory reference controller: every check is its own test, so a broken check names the contract it
 * proves rather than "conformance failed". A web or TUI adapter adds a file with its own fixture and the same loop.
 */

const initial: UiSnapshot = {
  revision: 0,
  surface: 'web',
  place: { _tag: 'web', url: 'http://localhost/', route: 'home' },
  overlays: [],
  focus: null,
  items: [],
  composerLength: 0,
  islands: {},
}

const open = defineUiCommand({
  id: 'thread.open',
  label: 'Open thread',
  input: Schema.Struct({ thread: Schema.String, limit: Schema.NumberFromString }),
  authority: 'any',
  affects: ['route.thread', 'items.threads'],
})

const human = defineUiCommand({ id: 'review.accept', label: 'Accept review', input: Schema.Struct({}), authority: 'human', affects: ['items.reviews'] })

const guarded = defineUiCommand({
  id: 'palette.close',
  label: 'Close the palette',
  input: Schema.Struct({}),
  when: snapshot => snapshot.overlays.length > 0,
  authority: 'any',
  affects: ['overlays'],
})

const slow = defineUiCommand({ id: 'thread.refresh', label: 'Refresh threads', input: Schema.Struct({}), authority: 'any', affects: ['items.threads'] })

/** The fake's whole state transition: a new revision, and the id of what ran in one island's state. */
const apply = (work: MemoryUiWork): UiSnapshot => ({
  ...work.snapshot,
  revision: work.snapshot.revision + 1,
  islands: { ...work.snapshot.islands, lastCommand: work.command.id },
})

const make = (signals: UiControllerSignals): Effect.Effect<UiController> =>
  makeMemoryUiController({
    commands: [open, human, guarded, slow],
    snapshot: initial,
    apply,
    effect: work =>
      work.command.id === slow.id ? Deferred.succeed(signals.started, undefined).pipe(Effect.andThen(Deferred.await(signals.gate))) : Effect.void,
  })

const fixture: UiControllerFixture = {
  name: 'in-memory reference controller',
  make,
  open: { id: open.id, input: { thread: 'threads.demo', limit: '5' }, decoded: { thread: 'threads.demo', limit: 5 }, rejected: { thread: 5, limit: '5' } },
  human: { id: human.id, input: {}, decoded: {}, rejected: null },
  guarded: { id: guarded.id, input: {}, decoded: {}, rejected: null },
  slow: { id: slow.id, input: {}, decoded: {}, rejected: null },
}

describe('the ui-control conformance kit, on the in-memory reference controller', () => {
  for (const check of conformanceChecks(fixture)) it.effect(check.name, () => check.run)

  it.effect('runs every check in order and names each one that passed', () =>
    Effect.gen(function* () {
      const passed = yield* runConformance(fixture)
      assert.deepStrictEqual(
        passed,
        conformanceChecks(fixture).map(check => check.name),
      )
    }),
  )

  it.effect('settles immediately after a refusal, with nothing left queued', () =>
    Effect.gen(function* () {
      const controller = yield* make({ started: yield* Deferred.make<void>(), gate: yield* Deferred.make<void>() })
      yield* controller.run(guarded.id, {}, { _tag: 'human' }).pipe(Effect.exit)
      const records = yield* controller.records()
      yield* controller.settled()
      assert.strictEqual(records.length, 1)
      assert.strictEqual((yield* controller.snapshot()).revision, 0)
    }),
  )
})

describe('the kit bites', () => {
  /** The same surface with one difference: `review.accept` accepts an agent, so the authority contract is broken. */
  const lenient = defineUiCommand({ id: human.id, label: human.label, input: Schema.Struct({}), authority: 'any', affects: ['items.reviews'] })
  const broken: UiControllerFixture = {
    ...fixture,
    make: signals =>
      makeMemoryUiController({
        commands: [open, lenient, guarded, slow],
        snapshot: initial,
        apply,
        effect: work =>
          work.command.id === slow.id ? Deferred.succeed(signals.started, undefined).pipe(Effect.andThen(Deferred.await(signals.gate))) : Effect.void,
      }),
  }

  it.effect('fails a controller that lets an agent run a human command', () =>
    Effect.gen(function* () {
      const check = conformanceChecks(broken).find(each => each.name === 'refuses a human command for an agent caller')
      assert.isDefined(check)
      const exit = yield* check.run.pipe(Effect.exit)
      assert.isTrue(exit._tag === 'Failure', 'the kit must fail a controller that skips the authority check')
    }),
  )
})
