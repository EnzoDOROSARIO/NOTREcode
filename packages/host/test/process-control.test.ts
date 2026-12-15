import { assert, describe, it } from '@effect/vitest'
import { Effect, Queue, Stream } from 'effect'
import { ProcessControl } from '../src/process-control.ts'

const { mailboxSignal, mailboxSignals, postSignal } = ProcessControl

/** A pid no process of this machine holds for the length of a test: the mailbox is keyed by pid, not by a live process. */
const unusedPid = () => 2_000_000_000 + Math.floor(Math.random() * 100_000_000)

describe('the signal mailbox (what Windows cannot deliver)', () => {
  it('carries the signals Windows has no delivery for, and no other', () => {
    assert.deepStrictEqual([...mailboxSignals].sort(), ['SIGHUP', 'SIGUSR2'])
  })

  it.live('delivers each posted signal once, a signal posted before the watch included', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pid = unusedPid()
        // Posted before anyone listens: a takeover may ask before the old server subscribed.
        postSignal(pid, 'SIGUSR2')
        const received = yield* Queue.unbounded<string>()
        yield* mailboxSignal(pid, 'SIGUSR2').pipe(
          Stream.runForEach(signal => Queue.offer(received, signal)),
          Effect.forkScoped,
        )
        assert.strictEqual(yield* Queue.take(received), 'SIGUSR2')
        postSignal(pid, 'SIGUSR2')
        assert.strictEqual(yield* Queue.take(received), 'SIGUSR2')
        // Another pid's signal and another signal name are not this stream's.
        postSignal(pid + 1, 'SIGUSR2')
        postSignal(pid, 'SIGHUP')
        postSignal(pid, 'SIGUSR2')
        assert.strictEqual(yield* Queue.take(received), 'SIGUSR2')
        assert.strictEqual(yield* Queue.size(received), 0)
        // The stray letters are drained by streams of their own, so the mailbox is left empty.
        const strays = yield* Queue.unbounded<string>()
        yield* Stream.merge(mailboxSignal(pid + 1, 'SIGUSR2'), mailboxSignal(pid, 'SIGHUP')).pipe(
          Stream.runForEach(signal => Queue.offer(strays, signal)),
          Effect.forkScoped,
        )
        assert.deepStrictEqual([yield* Queue.take(strays), yield* Queue.take(strays)].sort(), ['SIGHUP', 'SIGUSR2'])
      }),
    ),
  )
})
