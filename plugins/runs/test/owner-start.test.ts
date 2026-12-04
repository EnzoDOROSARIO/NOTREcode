import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, CallerOwner, definePlugin, type KernelShape, type Participant, withInvocation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { awaitEvent, runChild, runKind, runsChildren, runsGet, runsKinds, runsList, runsResume, runsStart } from '../src/index.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

const ownerKind = 'fixture.owner-only'
const ownerHoldKind = 'fixture.owner-only-hold'
const parentKind = 'fixture.owner-parent'
const Output = Schema.Struct({ ok: Schema.Boolean })

const plugin = definePlugin({
  id: 'fixture-owner-start',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: ownerKind,
      description: 'Requires the owner.',
      input: Schema.Struct({}),
      output: Output,
      startOperation: 'agent.run',
      ownerOnly: true,
      run: () => Effect.succeed({ ok: true }),
    }),
    ...runKind({
      kind: ownerHoldKind,
      description: 'Requires the owner and parks on an event, so resuming it re-drives the kind.',
      input: Schema.Struct({}),
      output: Output,
      startOperation: 'agent.run',
      ownerOnly: true,
      run: () => Effect.as(awaitEvent('hold'), { ok: true }),
    }),
    ...runKind({
      kind: parentKind,
      description: 'Starts the owner-only kind as a child.',
      input: Schema.Struct({}),
      output: Output,
      startOperation: null,
      run: () => runChild(ownerKind, {}, { input: Schema.Struct({}), output: Output }),
    }),
  ]),
})

const session = <A, E>(use: (kernel: KernelShape) => Effect.Effect<A, E, never>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const dirs = yield* scratch
      return yield* use(yield* bootKernel({ db: dirs.db, plugins: [plugin] }))
    }),
  ).pipe(Effect.provide(platform))

const start = (kernel: KernelShape, kind: string, runId: string) => kernel.invoke(runsStart, { kind, input: {}, runId })

const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: participant.id })

const owner: Participant = { id: 'local', kind: 'human' }
const trigger: Participant = { id: 'trigger:nightly', kind: 'automation' }
const delegation: Participant = { id: 'delegation:parent', kind: 'automation', onBehalfOf: owner }
const agent: Participant = { id: 'agent:helper', kind: 'agent' }
const peer: Participant = { id: 'peer:other', kind: 'human', installation: 'other-installation' }

describe('owner-only run kinds', () => {
  it.effect('runs.kinds lists the kind as owner-only', () =>
    session(kernel =>
      Effect.gen(function* () {
        const kinds = yield* kernel.invoke(runsKinds, {})
        assert.strictEqual(kinds.find(entry => entry.kind === ownerKind)?.ownerOnly, true)
        assert.strictEqual(kinds.find(entry => entry.kind === parentKind)?.ownerOnly, undefined)
      }),
    ),
  )

  it.effect('refuses a generic grant even when it includes the start operation', () =>
    session(kernel =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(start(kernel, ownerKind, 'guest').pipe(Effect.provideService(CallerGrant, new Set(['runs.start', 'agent.run']))))
        assert.strictEqual(refused._tag, 'OperationDenied')
        if (refused._tag !== 'OperationDenied') return
        assert.include(refused.reason, 'owner-only')
        assert.include(refused.reason, 'mao runs start', 'names how the owner starts it')
        assert.deepStrictEqual(yield* kernel.invoke(runsList, {}), [])
      }),
    ),
  )

  it.effect('refuses a trigger, a delegation, an agent and another installation, which carry no grant', () =>
    session(kernel =>
      Effect.gen(function* () {
        for (const participant of [trigger, delegation, agent, peer]) {
          const refused = yield* Effect.flip(start(kernel, ownerKind, `as-${participant.id}`).pipe(as(participant)))
          assert.strictEqual(refused._tag, 'OperationDenied', participant.id)
        }
        assert.deepStrictEqual(yield* kernel.invoke(runsList, {}), [])
      }),
    ),
  )

  it.effect('starts it for the person at the keyboard and for the owner session, whose grant does not matter', () =>
    session(kernel =>
      Effect.gen(function* () {
        assert.strictEqual((yield* start(kernel, ownerKind, 'keyboard').pipe(as(owner))).state, 'completed')
        const ownerSession = start(kernel, ownerKind, 'owner-session').pipe(
          Effect.provideService(CallerGrant, new Set(['runs.start', 'agent.run'])),
          Effect.provideService(CallerOwner, true),
        )
        assert.strictEqual((yield* ownerSession).state, 'completed')
      }),
    ),
  )

  it.effect('refuses resuming an owner-only run to a granted caller, and lets the owner resume it', () =>
    session(kernel =>
      Effect.gen(function* () {
        assert.strictEqual((yield* start(kernel, ownerHoldKind, 'hold')).state, 'waiting')
        const resume = kernel.invoke(runsResume, { runId: 'hold' })
        const refused = yield* Effect.flip(resume.pipe(Effect.provideService(CallerGrant, new Set(['runs.resume', 'agent.run']))))
        assert.strictEqual(refused._tag, 'OperationDenied')
        assert.strictEqual((yield* resume.pipe(as(trigger), Effect.flip))._tag, 'OperationDenied')
        assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'hold' })).state, 'waiting')
        assert.strictEqual((yield* resume).state, 'waiting')
      }),
    ),
  )

  it.effect('runChild refuses an owner-only child for a parent a trigger started, before writing the child', () =>
    session(kernel =>
      Effect.gen(function* () {
        const parent = yield* start(kernel, parentKind, 'trigger-parent').pipe(as(trigger))
        assert.strictEqual(parent.state, 'failed')
        assert.include(parent.reason ?? '', 'owner-only')
        assert.deepStrictEqual(yield* kernel.invoke(runsChildren, { runId: 'trigger-parent' }), [])
        const owned = yield* start(kernel, parentKind, 'owner-parent')
        assert.strictEqual(owned.state, 'completed')
      }),
    ),
  )
})
