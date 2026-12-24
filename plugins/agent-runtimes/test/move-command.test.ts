import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { ClaudeSessions } from '../src/claude-session.ts'
import { makeTracker } from '../src/process.ts'

/**
 * How long "Send now" waits for a warm Claude Code before it interrupts the turn, on the test clock. The lines are the
 * ones claude 2.1.354 printed on 2026-12-24, shortened to the fields we read (research/long-commands-2026-12-23.md).
 */

const pressed = 'ac6a5694-b22d-4726-83fe-66bbc423fcc5'
const started = JSON.stringify({ type: 'command_lifecycle', command_uuid: pressed, state: 'started' })
const moved = JSON.stringify({ type: 'system', subtype: 'task_updated', task_id: 'b9jd8f0sm', patch: { is_backgrounded: true } })
const ended = JSON.stringify({ type: 'system', subtype: 'task_updated', task_id: 'bmvpz7kwh', patch: { status: 'completed', end_time: 1 } })
const success = (id: string) => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response: {} } })
const unknown = (id: string) =>
  JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'Unsupported control request subtype: background_tasks' } })

/** A press on a turn whose CLI prints `replies` to the ask; `waitsAfter` lets time pass and says whether it still waits. */
const press = Effect.fnUntraced(function* (replies: (requestId: string) => ReadonlyArray<string>) {
  const tracker = yield* makeTracker([pressed], false)
  const write = (text: string) => {
    const asked: { readonly request_id: string } = JSON.parse(text)
    return Effect.forEach(replies(asked.request_id), tracker.observe, { discard: true })
  }
  const fiber = yield* Effect.forkChild(ClaudeSessions.moveCommand({ warm: { write, movement: tracker.movement, taken: tracker.taken }, messageId: pressed }))
  const waitsAfter = (time: Parameters<typeof TestClock.adjust>[0]) => Effect.map(TestClock.adjust(time), () => fiber.pollUnsafe() === undefined)

  return { tracker, waitsAfter }
})

describe('Send now and the command it waits behind', () => {
  it.effect('with no command to move it does not wait', () =>
    Effect.gen(function* () {
      const writing = yield* press(id => [success(id)])
      assert.isFalse(yield* writing.waitsAfter(0))
      const another = yield* press(id => [ended, success(id)])
      assert.isFalse(yield* another.waitsAfter(0), 'the end of an earlier background command is not a move')
      const old = yield* press(id => [unknown(id)])
      assert.isFalse(yield* old.waitsAfter(0), 'a CLI that does not know the request moved nothing')
    }),
  )

  it.effect('after a move it waits for the message, and ends as soon as the CLI reads it', () =>
    Effect.gen(function* () {
      const { tracker, waitsAfter } = yield* press(id => [moved, success(id)])
      assert.isTrue(yield* waitsAfter('800 millis'))
      yield* tracker.observe(started)
      assert.isFalse(yield* waitsAfter(0))
    }),
  )

  // A command that cannot move now may move later; a CLI too old for the request never moves one, and the thread says so.
  it.effect('a CLI too old for the request is told apart from one with nothing to move', () =>
    Effect.gen(function* () {
      const refused = (id: string) => JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: id } })
      const tracker = yield* makeTracker([pressed], false)
      const did = Effect.fnUntraced(function* (id: string, lines: ReadonlyArray<string>) {
        const answer = yield* tracker.movement(id)
        yield* Effect.forEach(lines, tracker.observe, { discard: true })
        return yield* Deferred.await(answer)
      })
      assert.strictEqual(yield* did('old', [unknown('old')]), 'unsupported')
      assert.strictEqual(yield* did('refused', [refused('refused')]), 'nothing')
      assert.strictEqual(yield* did('idle', [success('idle')]), 'nothing')
      assert.strictEqual(yield* did('busy', [moved, success('busy')]), 'moved')
    }),
  )

  it.effect('after a move the message has 2 seconds', () =>
    Effect.gen(function* () {
      const { waitsAfter } = yield* press(id => [moved, success(id)])
      assert.isTrue(yield* waitsAfter('1999 millis'))
      assert.isFalse(yield* waitsAfter('1 millis'))
    }),
  )

  it.effect('a CLI that does not answer holds the press for half a second', () =>
    Effect.gen(function* () {
      const { waitsAfter } = yield* press(() => [])
      assert.isTrue(yield* waitsAfter('499 millis'))
      assert.isFalse(yield* waitsAfter('1 millis'))
    }),
  )
})
