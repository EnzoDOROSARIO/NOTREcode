import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Fiber, FileSystem, Option, Path, Queue } from 'effect'
import * as Terminal from 'effect/Terminal'
import { TestClock } from 'effect/testing'
import { openTuiReplay } from '../src/replay/viewer.ts'
import { keyInput } from './harness.ts'

/**
 * A recording opened from a file can reach the end of its input: a person piped keys into a script, or closed the
 * terminal's input. The viewer's reader then has nothing left to deliver, and the player has to notice, so
 * `openTuiReplay` returns and the screen is restored. The test terminal is built here rather than taken from
 * `harness.ts`, because only this one lets the test end its own input queue.
 */

const archiveOf = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* fs.readFileString(path.join(import.meta.dirname, '__replay__', 'tui-session.maoreplay'))
})

describe('the replay viewer at the end of its input', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('ending the input after → draws frame 2 and exits', () =>
      Effect.gen(function* () {
        const archive = yield* archiveOf
        const inputs = yield* Queue.bounded<Terminal.UserInput, Cause.Done>(1024)
        const output: Array<string> = []
        const terminal = Terminal.make({
          columns: Effect.succeed(80),
          rows: Effect.succeed(24),
          size: Effect.die('not a terminal'),
          readInput: Effect.succeed(inputs),
          readLine: Effect.never,
          display: text => Effect.sync(() => void output.push(text)),
        })
        const fiber = yield* Effect.forkScoped(
          openTuiReplay({ archive, name: 'tui-session.maoreplay', color: '256' }).pipe(Effect.provideService(Terminal.Terminal, terminal)),
        )
        // One step, then no more input at all: the signal is queued before the queue ends, so it is served first.
        yield* Queue.offer(inputs, keyInput('right'))
        yield* Queue.end(inputs)
        // A bound, not a delay: it only elapses when the viewer does not end. It runs on the live clock because a
        // `TestClock.adjust` wakes its timers in one scheduler round, before the viewer's fiber has had a turn.
        const result = yield* TestClock.withLive(Fiber.join(fiber).pipe(Effect.timeoutOption('1 second')))
        assert.isTrue(Option.isSome(result), 'the viewer ends when its input ends')
        const written = output.join('')
        assert.include(written, 'frame 2/', 'the step queued before the end was drawn first')
        assert.isTrue(written.endsWith('\u001b[?1049l'), 'the screen is restored on the way out')
      }),
    )
  })
})
