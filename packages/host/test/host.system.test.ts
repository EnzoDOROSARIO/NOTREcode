import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path, Queue, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { nodeHost } from '../src/node.ts'

describe('nodeHost across processes', () => {
  it.layer(NodeServices.layer)(it => {
    // Spawns a Node child and waits for it to boot and exit; process startup takes longer than the 2 s default on a loaded machine.
    it.effect(
      'signals a detached group, delivers it to onSignal, and exits with setExitCode',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const path = yield* Path.Path
            const child = yield* path.fromFileUrl(new URL('./fixtures/signal-child.ts', import.meta.url))
            const handle = yield* ChildProcess.make(nodeHost.execPath, [child], { detached: true, stdin: 'ignore', stderr: 'inherit' })
            const lines = yield* Queue.unbounded<string>()
            yield* handle.stdout.pipe(
              Stream.decodeText,
              Stream.splitLines,
              Stream.runForEach(line => Queue.offer(lines, line)),
              Effect.forkScoped,
            )
            assert.strictEqual(yield* Queue.take(lines), 'ready')
            assert.isTrue(yield* nodeHost.isGroupAlive(handle.pid))
            yield* nodeHost.signalGroup({ pid: handle.pid, signal: 'SIGTERM' })
            assert.strictEqual(yield* Queue.take(lines), 'received SIGTERM')
            const exitCode = yield* handle.exitCode
            assert.strictEqual(Number(exitCode), 7)
            assert.isFalse(yield* nodeHost.isAlive(handle.pid))
          }),
        ),
      15_000,
    )
  })
})
