import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Queue, Stream } from 'effect'
import { nodeHost } from '../src/node.ts'
import { ProcessControl } from '../src/process-control.ts'

const { mailboxSignal, mailboxSignals, postSignal } = ProcessControl

/** A pid no process of this machine holds for the length of a test. */
const unusedPid = () => 2_000_000_000 + ((globalThis.crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % 100_000_000)

/** A scratch mailbox, removed with the test scope: a test never writes to the per-user one a live `notre serve` reads. */
const scratchMailbox = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem

  return { fs, directory: yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-signals-' }) }
})

describe('the signal mailbox (what Windows cannot deliver)', () => {
  it('carries the signal Windows has no delivery for and notrecode sends, and no other', () => {
    assert.deepStrictEqual([...mailboxSignals], ['SIGUSR2'])
  })

  it.live('delivers each posted signal once, a signal posted before the watch included', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, fs } = yield* scratchMailbox
        const pid = unusedPid()
        const mailbox = { directory, pollMs: 50 }
        // Posted before anyone listens: a takeover may ask before the old server subscribed.
        postSignal(pid, 'SIGUSR2', mailbox)
        const received = yield* Queue.unbounded<string>()
        yield* mailboxSignal(pid, 'SIGUSR2', { ...mailbox, startedAt: 0 }).pipe(
          Stream.runForEach(signal => Queue.offer(received, signal)),
          Effect.forkScoped,
        )
        assert.strictEqual(yield* Queue.take(received), 'SIGUSR2')
        postSignal(pid, 'SIGUSR2', mailbox)
        assert.strictEqual(yield* Queue.take(received), 'SIGUSR2')
        // Another pid's signal is not this stream's.
        postSignal(pid + 1, 'SIGUSR2', mailbox)
        postSignal(pid, 'SIGUSR2', mailbox)
        assert.strictEqual(yield* Queue.take(received), 'SIGUSR2')
        assert.strictEqual(yield* Queue.size(received), 0)
        assert.deepStrictEqual(
          (yield* fs.readDirectory(directory)).map(name => name.split('.')[0]),
          [String(pid + 1)],
          'delivered letters are removed; the other pid keeps its own',
        )
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  // A letter left for a pid that died before reading it would reach the next process given that pid (a `notre serve`
  // reading it as a takeover request): the receiver drops what was posted before it started.
  it.live('a letter posted before the receiving process started is removed unread', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, fs } = yield* scratchMailbox
        const pid = unusedPid()
        yield* fs.writeFileString(`${directory}/${String(pid)}.SIGUSR2.1-stale`, '')
        const received = yield* Queue.unbounded<string>()
        yield* mailboxSignal(pid, 'SIGUSR2', { directory, pollMs: 50, startedAt: 1_000 }).pipe(
          Stream.runForEach(signal => Queue.offer(received, signal)),
          Effect.forkScoped,
        )
        postSignal(pid, 'SIGUSR2', { directory })
        assert.strictEqual(yield* Queue.take(received), 'SIGUSR2')
        assert.strictEqual(yield* Queue.size(received), 0, 'the stale letter is not delivered')
        assert.deepStrictEqual(yield* fs.readDirectory(directory), [], 'and it is removed')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a signal to a pid nobody holds fails like process.kill, and leaves no letter', () =>
    Effect.gen(function* () {
      const pid = unusedPid()
      const failure = yield* Effect.flip(nodeHost.signal({ pid, signal: 'SIGUSR2' }))
      assert.strictEqual(failure._tag, 'HostSignalFailed')
      const fs = yield* FileSystem.FileSystem
      const mailbox = `${globalThis.process.env['TEMP'] ?? globalThis.process.env['TMPDIR'] ?? '/tmp'}/notrecode-signals`
      const letters = yield* fs.readDirectory(mailbox).pipe(Effect.orElseSucceed(() => []))
      assert.isFalse(
        letters.some(name => name.startsWith(`${String(pid)}.`)),
        'no letter waits for a process that may later get this pid',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
