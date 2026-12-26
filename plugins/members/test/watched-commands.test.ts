import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { threadsShare, threadsUnshare } from '@notrecode/members/contracts'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { agentOf, alice, bob, boot, carol, dave, decodeId, guest, job, root, scene } from './thread-scene.ts'

/**
 * A watch runs a command: what the command is and what it printed is shown to who may approve in the threads the trigger
 * names, and everyone else who reads the trigger is told that a command is there.
 */
const Row = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  enabled: Schema.Boolean,
  fires: Schema.Number,
  lastFiredAt: Schema.NullOr(Schema.Number),
  source: Schema.Struct({ type: Schema.String, config: Schema.Record(Schema.String, Schema.Json) }),
})
/** What a change may touch, as the owner reads it. */
const decodeChanged = Schema.decodeUnknownEffect(
  Schema.Struct({ name: Schema.String, enabled: Schema.Boolean, once: Schema.Boolean, source: Schema.Json, action: Schema.Json }),
)
const decodeRow = Schema.decodeUnknownEffect(Row)
const decodeCreated = Schema.decodeUnknownEffect(Schema.Struct({ trigger: Schema.Struct({ id: Schema.String }) }))
const decodeFires = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ outcome: Schema.String, reason: Schema.String, event: Schema.Struct({ summary: Schema.String }) })),
)
const command = 'test -f /tmp/hall'
const words = ['hall', 'swept']
const people = [
  ['owner', root, true],
  ['creator', alice, true],
  ['member', dave, true],
  ['agent of a member', agentOf(dave), true],
  ['job for nobody', job, true],
  ['viewer', bob, false],
  ['agent of a viewer', agentOf(bob), false],
  ['guest', guest, false],
] as const

describe('the command a trigger runs', () => {
  it.live('is shown to whoever may approve in its thread, and everyone else reads the rest of the row', () =>
    boot(
      Effect.gen(function* () {
        const { read, said, shared } = yield* scene
        const { trigger: poll } = yield* read(alice, 'wake.me', { threadId: shared.id, on: 'poll', target: command, every: '2h' }).pipe(
          Effect.flatMap(decodeCreated),
        )
        const { trigger: script } = yield* read(alice, 'wake.me', { threadId: shared.id, on: 'script', target: `${command} --lines ${'x'.repeat(120)}` }).pipe(
          Effect.flatMap(decodeCreated),
        )
        const { id: named } = yield* read(root, 'triggers.create', {
          name: `Is ${command} true`,
          enabled: false,
          source: { type: 'poll', config: { command, every: '2h' } },
          action: { _tag: 'Wake', threadId: shared.id, message: 'Look again' },
        }).pipe(Effect.flatMap(decodeId))
        for (const id of [poll.id, script.id, named]) {
          yield* read(root, 'triggers.disable', { id })
          yield* read(root, 'triggers.fire', { id, dryRun: true, summary: `${command} changed`, data: { value: 'swept' } })
        }
        for (const [name, who, whole] of people)
          for (const [operation, input] of [
            ['triggers.list', {}],
            ['triggers.list', { threadId: shared.id }],
            ['triggers.history', {}],
            ...[poll.id, script.id, named].flatMap(
              id =>
                [
                  ['triggers.get', { id }],
                  ['triggers.history', { id }],
                ] as const,
            ),
          ] as const) {
            const answer = yield* said(who, operation, input)
            const asked = `${name}: ${operation} ${JSON.stringify(input)}`
            assert.isTrue(answer.startsWith('[') || answer.startsWith('{'), `${asked} ${answer}`)
            assert.strictEqual(
              words.some(word => answer.includes(word)),
              whole,
              asked,
            )
          }
        // The rest of the row stays, and says that there is a command.
        const row = yield* read(bob, 'triggers.get', { id: poll.id }).pipe(Effect.flatMap(decodeRow))
        assert.deepStrictEqual(row, {
          id: poll.id,
          name: `wake ${shared.id} on poll a command`,
          title: 'Wake this thread',
          summary: 'poll a command every 2 hours',
          enabled: false,
          fires: 0,
          lastFiredAt: null,
          source: { type: 'poll', config: { command: '[redacted:arguments]', every: '2h' } },
        })
        const other = yield* read(bob, 'triggers.get', { id: named }).pipe(Effect.flatMap(decodeRow))
        assert.deepStrictEqual([other.name, other.title], ['Is a command true', 'Look again'])
        const fires = yield* read(bob, 'triggers.history', { id: poll.id }).pipe(Effect.flatMap(decodeFires))
        assert.deepStrictEqual(fires, [
          {
            outcome: 'dryRun',
            reason: 'this trigger runs a command: whoever may approve in its thread sees why',
            event: { summary: 'a command' },
          },
        ])
        // A trigger that runs none is shown as before.
        assert.include(yield* said(bob, 'triggers.get', { id: shared.trigger }), 'Shared wake')
        assert.include(yield* said(bob, 'triggers.history', { id: shared.trigger }), 'Shared fire')
      }),
    ),
  )

  it.live('is shown to who may approve in every thread the trigger names; one that names none, to an admin', () =>
    boot(
      Effect.gen(function* () {
        const { kernel, read, said, shared } = yield* scene
        const { id: own } = yield* kernel.invoke(threadsCreate, { title: 'Own' }).pipe(withInvocation(alice))
        yield* kernel.invoke(threadsUnshare, { thread: own }).pipe(withInvocation(alice))
        yield* kernel.invoke(threadsShare, { thread: own, with: 'dave', rights: ['read'] }).pipe(withInvocation(alice))
        const watch = { type: 'poll', config: { command, every: '2h' } }
        const make = (name: string, action: Schema.Json) =>
          read(root, 'triggers.create', { name, enabled: false, source: watch, action }).pipe(
            Effect.flatMap(decodeId),
            Effect.map(({ id }) => id),
          )
        const wake = (threadId: string) => ({ _tag: 'Wake', threadId, message: 'Look again' })
        const both = yield* make('Both', { _tag: 'Steps', steps: [wake(shared.id), wake(own)] })
        const none = yield* make('None', { _tag: 'Invoke', operation: 'threads.list', input: {} })
        const sees = (who: Invocation, id: string) =>
          Effect.map(said(who, 'triggers.get', { id }), answer => (answer.includes(id) ? answer.includes('hall') : answer))
        assert.deepStrictEqual(yield* Effect.forEach([root, alice, job, dave, agentOf(dave)], who => sees(who, both)), [true, true, true, false, false])
        assert.deepStrictEqual(yield* Effect.forEach([root, job, alice, dave, bob], who => sees(who, none)), [true, true, false, false, false])
        assert.strictEqual(yield* sees(carol, both), 'OperationDenied')
      }),
    ),
  )

  it.live('is not told by changing the trigger to who may steer there and not approve', () =>
    boot(
      Effect.gen(function* () {
        const { kernel, read, said, shared } = yield* scene
        yield* kernel.invoke(threadsShare, { thread: shared.id, with: 'bob', rights: ['read', 'steer'] }).pipe(withInvocation(alice))
        const { trigger } = yield* read(alice, 'wake.me', { threadId: shared.id, on: 'poll', target: command, every: '2h' }).pipe(Effect.flatMap(decodeCreated))
        for (const [operation, input] of [
          ['triggers.disable', { id: trigger.id }],
          ['triggers.update', { id: trigger.id, once: true }],
          ['triggers.fire', { id: trigger.id, dryRun: true, summary: `${command} changed` }],
          ['triggers.enable', { id: trigger.id }],
          ['triggers.remove', { id: trigger.id, confirm: true }],
        ] as const) {
          const answer = yield* said(bob, operation, input)
          assert.include(answer, trigger.id, operation)
          assert.notInclude(answer, 'hall', operation)
        }
      }),
    ),
  )

  it.live('is moved or replaced only by who may approve in every thread the trigger names', () =>
    boot(
      Effect.gen(function* () {
        const { kernel, read, said, shared } = yield* scene
        const { id: own } = yield* kernel.invoke(threadsCreate, { title: 'Own' }).pipe(withInvocation(alice))
        for (const [thread, rights] of [
          [shared.id, ['read', 'steer']],
          [own, ['read', 'steer', 'approve']],
        ] as const)
          yield* kernel.invoke(threadsShare, { thread, with: 'bob', rights: [...rights] }).pipe(withInvocation(alice))
        const { trigger } = yield* read(alice, 'wake.me', { threadId: shared.id, on: 'poll', target: command, every: '2h' }).pipe(Effect.flatMap(decodeCreated))
        const { id } = trigger
        const stored = read(root, 'triggers.get', { id }).pipe(Effect.flatMap(decodeChanged))
        const before = yield* stored
        const moved = { _tag: 'Wake', threadId: own, message: 'Look again' }
        const { source: seen } = yield* read(bob, 'triggers.get', { id }).pipe(Effect.flatMap(decodeRow))
        const harmless = { type: 'timer', config: { every: '2h' } }
        for (const who of [bob, agentOf(bob)])
          for (const [operation, input] of [
            ['triggers.update', { id, action: moved }],
            ['triggers.update', { id, source: seen }],
            ['triggers.update', { id, source: harmless }],
            ['triggers.update', { id, where: [{ path: 'data.output', op: 'contains', value: 'a' }] }],
            ['triggers.update', { id, dedupKey: '{{event.data.output}}' }],
            ['triggers.create', { id, name: 'Taken', source: seen, action: moved }],
            ['triggers.create', { id, name: 'Taken', source: harmless, action: moved }],
          ] as const) {
            assert.strictEqual(yield* said(who, operation, input), 'OperationDenied', `${operation} ${JSON.stringify(input)}`)
            assert.deepStrictEqual(yield* stored, before)
          }
        const refusal = yield* read(bob, 'triggers.update', { id, action: moved }).pipe(Effect.flip)
        assert.include(JSON.stringify(refusal), 'may approve in every thread it names')
        // What says nothing of the command stays with who may steer.
        assert.include(yield* said(bob, 'triggers.update', { id, name: 'Renamed' }), 'Renamed')
        assert.include(yield* said(bob, 'triggers.disable', { id }), '"enabled":false')
        assert.deepStrictEqual(yield* stored, { ...before, name: 'Renamed', enabled: false })
        // One that runs none is changed as before, by who may steer.
        assert.include(yield* said(bob, 'triggers.update', { id: shared.trigger, action: moved }), own)
        // Its creator changes both.
        const next = { type: 'poll', config: { command: 'test -f /tmp/attic', every: '3h' } }
        assert.include(yield* said(alice, 'triggers.update', { id, source: next }), 'attic')
        assert.include(yield* said(alice, 'triggers.update', { id, action: moved }), own)
        // One that names no thread is an admin's, and a job for nobody changes it as before.
        const none = { name: 'None', enabled: false, source: next, action: { _tag: 'Invoke', operation: 'threads.list', input: {} } }
        const { id: wide } = yield* read(root, 'triggers.create', none).pipe(Effect.flatMap(decodeId))
        assert.strictEqual(yield* said(alice, 'triggers.update', { id: wide, action: moved }), 'OperationDenied')
        assert.include(yield* said(job, 'triggers.update', { id: wide, source: harmless }), '"timer"')
      }),
    ),
  )
})
