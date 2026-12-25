import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { type PlacementFacts, threadsPlacementFacts } from '@notrecode/threads/facts'
import { Clock, Effect, Layer, Queue, type Scope, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { delegationSubagentsWatch } from '../src/contracts.ts'
import { delegationPlugin } from '../src/plugin.ts'

/**
 * Each time one subagent moved, the state of every subagent its coordinator ever had was read again: 1,619 reads in 45
 * minutes of one server, half of them near 99 kB or more (2026-12-25).
 */

const parent = 'coordinator'
/** When the wake a subagent waits for counts as never coming, in this file. */
const wakeLimit = 600_000

/** An open page on a coordinator with two subagents at work and one that waits for a wake; the test says what each does. */
const openPage = Effect.gen(function* () {
  const asked: Array<string> = []
  const states = new Map<string, Partial<PlacementFacts>>()
  const fixture = definePlugin({
    id: 'fixture-states',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(threadsPlacementFacts).around({
        name: 'count-threads',
        band: 'outermost',
        wrap: next => input =>
          Effect.andThen(
            Effect.sync(() => asked.push(...(input.threads ?? []))),
            next(input),
          ),
      }),
      // The agent loop and the triggers say what a thread does; here the test does, and the wake is dead by the clock alone.
      contribute(threadsPlacementFacts).finalize({
        name: 'states',
        band: 'resilience',
        map: read =>
          Effect.map(Clock.currentTimeMillis, now => ({
            facts: read.facts.map(facts => {
              const placed = { ...facts, ...states.get(facts.thread) }
              return placed.wake === null || now < wakeLimit ? placed : { ...placed, wake: { ...placed.wake, dead: 'it never came' } }
            }),
          })),
      }),
    ]),
  })
  const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), fixture, delegationPlugin({ stalledMinutes: 0, limitResume: { enabled: false } })])
  const sql = yield* SqlClient.SqlClient
  const child = (title: string, state: Partial<PlacementFacts>) =>
    Effect.gen(function* () {
      const thread = yield* kernel.invoke(threadsCreate, { title })
      states.set(thread.id, state)
      const row = { child_thread: thread.id, parent_thread: parent, run_id: `run ${title}`, agent: 'worker', title, task: 'a task' }
      yield* sql`INSERT INTO delegations ${sql.insert({ ...row, depth: 1, created_at: 1, reported_at: 1 })}`

      return thread.id
    })
  const works = { state: 'working' as const, startedAt: 1, endedAt: null }
  const one = yield* child('one', works)
  yield* child('two', works)
  yield* child('parked', { state: 'waiting', startedAt: 1, endedAt: 2, wake: { on: 'A message', at: null } })
  const seen = yield* Queue.unbounded<ReadonlyArray<string>>()
  yield* kernel.stream(delegationSubagentsWatch, { threads: [parent] }).pipe(
    Stream.runForEach(event =>
      Queue.offer(seen, event.answer.rows.map(row => `${row.name}: ${row.state}${row.waitingOn === undefined ? '' : `, ${row.waitingOn}`}`).toSorted()),
    ),
    Effect.forkScoped,
  )
  const start = ['one: running', 'parked: running, A message', 'two: running']
  assert.deepStrictEqual(yield* Queue.take(seen), start)

  return { kernel, asked, states, one, next: Queue.take(seen), heard: Effect.map(Queue.size(seen), size => size > 0) }
})

const run = <A, E>(test: Effect.Effect<A, E, SqlClient.SqlClient | Scope.Scope>) =>
  test.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)))

const ended = { state: 'idle' as const, startedAt: 1, endedAt: 3 }

describe('a page on a coordinator whose subagents move', () => {
  it.effect('reads the state of the subagent that moved, and of no other', () =>
    run(
      Effect.gen(function* () {
        const { kernel, asked, states, one, next, heard } = yield* openPage
        asked.length = 0
        states.set(one, ended)
        // Flush by flush until the page heard of it, and never up to the 30 seconds after which everything is read again.
        const flush = Effect.andThen(kernel.invoke(messagesSend, { thread: one, parts: [{ _tag: 'Text', text: 'done' }] }), TestClock.adjust('2 seconds'))
        yield* flush.pipe(Effect.repeat({ times: 11, until: () => heard }))
        assert.isTrue(yield* heard)
        assert.notInclude(yield* next, 'one: running')
        assert.deepStrictEqual([...new Set(asked)], [one])
      }),
    ),
  )

  it.effect('shows a change nobody announced after 30 seconds', () =>
    run(
      Effect.gen(function* () {
        const { states, one, next } = yield* openPage
        states.set(one, ended)
        yield* TestClock.adjust('32 seconds')
        assert.notInclude(yield* next, 'one: running')
      }),
    ),
  )

  it.effect('marks a wake that never came though nothing moved', () =>
    run(
      Effect.gen(function* () {
        const { next } = yield* openPage
        yield* TestClock.adjust(wakeLimit + 32_000)
        assert.include(yield* next, 'parked: running, A message (it never came)')
      }),
    ),
  )
})
