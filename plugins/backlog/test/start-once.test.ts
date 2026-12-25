import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesSend, threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { runsGet } from '@notrecode/runs'
import { Deferred, Effect, Fiber, type Scope } from 'effect'
import { backlogClaim, backlogCreate, backlogGet, backlogStart, type Item } from '../src/contracts.ts'
import { as, scratch, session, untilItem } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)))

const alice: Participant = { id: 'agent:alice', kind: 'agent' }

const attemptsOf = (item: Item, type: 'thread' | 'run') => item.links.filter(link => link.type === type && link.relation === 'attempt').map(link => link.target)

/**
 * A message that names the item reaches the attempt's thread, and the board notes the mention, before `threads.create`
 * answers the start. It is the order the start's own prompt (`b:<id>`) runs into when its observer wins the write lock.
 */
const mentionedFirst = definePlugin({
  id: 'fixture-mentioned-first',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(threadsCreate).around({
      name: 'mention',
      band: 'policy',
      wrap: next => input =>
        Effect.gen(function* () {
          const thread = yield* next(input)
          const id = /^b:(\w+)/u.exec(thread.title)?.[1]
          if (id === undefined) return thread
          const kernel = yield* Kernel
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: `about b:${id}` }] }).pipe(Effect.orDie)
          yield* untilItem(id, item => item.links.some(link => link.type === 'thread' && link.target === thread.id)).pipe(Effect.orDie)

          return thread
        }),
    }),
  ]),
})

describe('backlog.start runs one attempt per item', () => {
  live('a thread the item was already mentioned in still becomes its attempt', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }], plugins: [mentionedFirst] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Mentioned first', status: 'todo' })
          const attempt = yield* kernel.invoke(backlogStart, { id: item.id }).pipe(as(alice))
          const linked = (yield* kernel.invoke(backlogGet, { id: item.id })).item
          assert.deepStrictEqual(attemptsOf(linked, 'thread'), [attempt.threadId], 'the attempt thread')
          assert.deepStrictEqual(attemptsOf(linked, 'run'), [attempt.runId], 'the attempt run')
          assert.lengthOf(
            linked.links.filter(link => link.type === 'thread'),
            1,
            'the mention became the attempt: one link per thread',
          )
        }),
      )
    }),
  )

  live('concurrent starts by one agent produce one attempt', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'One attempt', status: 'todo' })
          const threadsBefore = (yield* kernel.invoke(threadsList, {})).threads.length
          // One barrier releases both starts, so they enter the claim together: before either creates a thread or a turn.
          const gate = yield* Deferred.make<void>()
          const start = Effect.flatMap(Deferred.await(gate), () => kernel.invoke(backlogStart, { id: item.id }).pipe(as(alice)))
          const first = yield* Effect.forkChild(Effect.result(start))
          const second = yield* Effect.forkChild(Effect.result(start))
          yield* Deferred.succeed(gate, undefined)
          const outcomes = yield* Effect.all([Fiber.join(first), Fiber.join(second)])

          const started = outcomes.flatMap(outcome => (outcome._tag === 'Success' ? [outcome.success] : []))
          const refusals = outcomes.flatMap(outcome => (outcome._tag === 'Failure' ? [outcome.failure] : []))
          assert.lengthOf(refusals, 1, 'the second start of the same item by the same agent is refused')
          assert.lengthOf(started, 1)
          assert.strictEqual(refusals[0]?._tag, 'ClaimConflict')
          const attempt = started[0]
          if (attempt === undefined) return yield* Effect.die('no start won the item')
          if (refusals[0]?._tag === 'ClaimConflict') {
            assert.strictEqual(refusals[0].holder.id, alice.id, 'the holder named is the agent already starting it')
            assert.include(refusals[0].hint, 'reconcile', 'the refusal says how to recover')
          }

          const linked = yield* Effect.gen(function* () {
            const read = yield* kernel.invoke(backlogGet, { id: item.id })

            return read.item
          })
          assert.deepStrictEqual(attemptsOf(linked, 'thread'), [attempt.threadId], 'one attempt thread')
          assert.deepStrictEqual(attemptsOf(linked, 'run'), [attempt.runId], 'one attempt run')
          assert.lengthOf((yield* kernel.invoke(threadsList, {})).threads, threadsBefore + 1, 'the refused start created no thread')
          assert.strictEqual(linked.claim?.holder.id, alice.id, 'the winner keeps its claim')
        }),
      )
    }),
  )

  live('a live claim of our own attempt refuses the repeat and names the attempt; backlog.claim still renews', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Repeat', status: 'todo' })
          const threadsBefore = (yield* kernel.invoke(threadsList, {})).threads.length
          const started = yield* kernel.invoke(backlogStart, { id: item.id }).pipe(as(alice))
          const held = (yield* kernel.invoke(backlogGet, { id: item.id })).item
          const claimAt = held.claim?.at
          if (claimAt === undefined) return yield* Effect.die('the start left no claim')

          const repeat = yield* Effect.flip(kernel.invoke(backlogStart, { id: item.id }).pipe(as(alice)))
          assert.strictEqual(repeat._tag, 'ClaimConflict')
          if (repeat._tag === 'ClaimConflict') {
            assert.strictEqual(repeat.holder.id, alice.id)
            assert.include(repeat.hint, `thread ${started.threadId}`, 'the refusal names the attempt already in flight')
            assert.include(repeat.hint, 'reconcile')
          }
          const afterRepeat = (yield* kernel.invoke(backlogGet, { id: item.id })).item
          assert.strictEqual(afterRepeat.claim?.at, claimAt, 'the refused start neither releases nor renews the live claim')
          assert.lengthOf((yield* kernel.invoke(threadsList, {})).threads, threadsBefore + 1, 'the refused start created no thread')
          assert.deepStrictEqual(attemptsOf(afterRepeat, 'run'), [started.runId], 'one run')

          const renewed = yield* kernel.invoke(backlogClaim, { id: item.id, leaseMinutes: 5 }).pipe(as(alice))
          assert.isAbove(renewed.revision, afterRepeat.revision, 'backlog.claim still renews the holder’s own lease')
          const afterRenew = yield* Effect.flip(kernel.invoke(backlogStart, { id: item.id }).pipe(as(alice)))
          assert.strictEqual(afterRenew._tag, 'ClaimConflict', 'a renewed claim is still a live claim: no second start')
        }),
      )
    }),
  )

  live('a claim without an attempt says to reconcile the start', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Held by hand', status: 'todo' })
          yield* kernel.invoke(backlogClaim, { id: item.id }).pipe(as(alice))
          const threadsBefore = (yield* kernel.invoke(threadsList, {})).threads.length
          const refused = yield* Effect.flip(kernel.invoke(backlogStart, { id: item.id }).pipe(as(alice)))
          assert.strictEqual(refused._tag, 'ClaimConflict')
          if (refused._tag === 'ClaimConflict') assert.include(refused.hint, 'reconcile the start')
          assert.lengthOf((yield* kernel.invoke(threadsList, {})).threads, threadsBefore, 'no thread for a refused start')
        }),
      )
    }),
  )

  live('a start that fails before the run releases its own claim and nothing else', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }], workspaces: {} },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Bad project', status: 'todo' })
          const failed = yield* Effect.flip(kernel.invoke(backlogStart, { id: item.id, project: dirs.workspace }).pipe(as(alice)))
          assert.strictEqual(failed._tag, 'BacklogFailure')
          const after = (yield* kernel.invoke(backlogGet, { id: item.id })).item
          assert.isNull(after.claim, 'the failed start released the claim it took')
          assert.strictEqual(after.attention, 'blocked')
          assert.deepStrictEqual(attemptsOf(after, 'run'), [], 'no run was started')

          // The released claim leaves the item startable: the next start takes a fresh claim of its own.
          const restarted = yield* kernel.invoke(backlogStart, { id: item.id }).pipe(as(alice))
          assert.strictEqual(restarted.item.claim?.holder.id, alice.id)
        }),
      )
    }),
  )

  live('a start on a picked route runs that route and names it as the holder, not a default agent', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Picked route', status: 'todo' })
          const route = { model: 'scripted/default', account: null, effort: 'high' as const }
          const started = yield* kernel.invoke(backlogStart, { id: item.id, route })
          assert.strictEqual(started.item.claim?.holder.id, 'scripted/default', 'the assignee names what runs')
          const run = yield* kernel.invoke(runsGet, { runId: started.runId })
          assert.deepInclude(run.input, { route }, 'the turn runs on the picked route')
          const both = yield* kernel.invoke(backlogCreate, { title: 'Two picks', status: 'todo' })
          const refused = yield* Effect.flip(kernel.invoke(backlogStart, { id: both.id, route, model: 'scripted/other' }))
          assert.strictEqual(refused._tag, 'ItemInvalid', 'a route and a model are two answers to one question')
        }),
      )
    }),
  )

  live('a person’s start that names no model is refused before anything is claimed or created', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Nothing picked', status: 'todo' })
          const threadsBefore = (yield* kernel.invoke(threadsList, {})).threads.length
          const refused = yield* Effect.flip(kernel.invoke(backlogStart, { id: item.id }))
          assert.strictEqual(refused._tag, 'ItemInvalid')
          if (refused._tag === 'ItemInvalid') assert.include(refused.hint, '--model')
          assert.isNull((yield* kernel.invoke(backlogGet, { id: item.id })).item.claim, 'nothing was claimed')
          assert.lengthOf((yield* kernel.invoke(threadsList, {})).threads, threadsBefore, 'no thread was created')
        }),
      )
    }),
  )
})
