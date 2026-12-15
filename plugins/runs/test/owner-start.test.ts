import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, CallerOwner, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { awaitEvent, runChild, runKind } from '../src/authoring.ts'
import { runsChildren, runsGet, runsKinds, runsList, runsResume, runsStart } from '../src/index.ts'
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
const forPeer: Participant = { id: 'delegation:peer', kind: 'automation', onBehalfOf: peer }
const granted = (...operations: ReadonlyArray<string>) => Effect.provideService(CallerGrant, new Set(operations))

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
        assert.include(refused.reason, 'notre runs start', 'names how the owner starts it')
        assert.include(refused.reason, 'the installation owner, or a trigger, agent or task the owner started', 'names who can run it')
        assert.deepStrictEqual(yield* kernel.invoke(runsList, {}), [])
      }),
    ),
  )

  it.effect("starts it for the owner's own trigger, delegation and agent: their chain is rooted at the owner", () =>
    session(kernel =>
      Effect.gen(function* () {
        for (const participant of [trigger, delegation, agent])
          assert.strictEqual((yield* start(kernel, ownerKind, `as-${participant.id}`).pipe(as(participant))).state, 'completed', participant.id)
      }),
    ),
  )

  it.effect('refuses a chain rooted in a grant, another installation or a delegation for one', () =>
    session(kernel =>
      Effect.gen(function* () {
        const refusals = [
          start(kernel, ownerKind, 'granted-agent').pipe(as(agent), granted('runs.start', 'agent.run')),
          start(kernel, ownerKind, 'granted-trigger').pipe(as(trigger), granted('runs.start', 'agent.run')),
          start(kernel, ownerKind, 'peer').pipe(as(peer)),
          start(kernel, ownerKind, 'for-peer').pipe(as(forPeer)),
        ]
        for (const refusal of refusals) assert.strictEqual((yield* Effect.flip(refusal))._tag, 'OperationDenied')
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
        assert.strictEqual((yield* resume.pipe(as(peer), Effect.flip))._tag, 'OperationDenied')
        assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'hold' })).state, 'waiting')
        assert.strictEqual((yield* resume).state, 'waiting')
        assert.strictEqual((yield* resume.pipe(as(trigger))).state, 'waiting')
      }),
    ),
  )

  it.effect('runChild refuses an owner-only child for a parent a grant started, before writing the child', () =>
    session(kernel =>
      Effect.gen(function* () {
        const parent = yield* start(kernel, parentKind, 'granted-parent').pipe(granted('runs.start', 'agent.run'))
        assert.strictEqual(parent.state, 'failed')
        assert.include(parent.reason ?? '', 'owner-only')
        assert.deepStrictEqual(yield* kernel.invoke(runsChildren, { runId: 'granted-parent' }), [])
        const owned = yield* start(kernel, parentKind, 'trigger-parent').pipe(as(trigger))
        assert.strictEqual(owned.state, 'completed')
      }),
    ),
  )
})
