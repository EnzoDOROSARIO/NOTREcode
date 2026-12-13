import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Cause, Config, Effect, FileSystem, Path, Queue, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { bootstrap, bootstrapInput } from '../bootstrap.ts'

/**
 * The worker bootstrap ends with its sender. A stub `node` stands in for the fleet worker: it prints `started`, then
 * either runs until something stops it (a worker nobody drains) or exits on its own (a drained one). The test keeps the
 * script's stdin in a queue, so closing it is the sender going away — no sleep, each step waits on the line before it.
 */

const stubNode = ['#!/bin/sh', 'echo started', 'if [ "$STUB_WORKER" = drain ]; then exit 0; fi', 'exec tail -f /dev/null', ''].join('\n')

const runBootstrap = (input: { readonly mode: 'run' | 'drain'; readonly closeStdin: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-bootstrap-' })
    const bin = path.join(root, 'bin')
    yield* fs.makeDirectory(bin)
    yield* fs.writeFileString(path.join(bin, 'node'), stubNode)
    yield* fs.writeFileString(path.join(bin, 'pnpm'), '#!/bin/sh\nexit 0\n')
    yield* fs.chmod(path.join(bin, 'node'), 0o755)
    yield* fs.chmod(path.join(bin, 'pnpm'), 0o755)
    const cache = path.join(root, 'cache')
    const searchPath = yield* Config.String('PATH')

    const stdin = yield* Queue.unbounded<Uint8Array, Cause.Done>()
    for (const chunk of bootstrapInput({ token: 'scratch-token', source: new TextEncoder().encode('// the worker bundle\n') })) yield* Queue.offer(stdin, chunk)
    const script = yield* spawner.spawn(
      ChildProcess.make('bash', ['-c', bootstrap({ port: '1', workerId: 'scratch' })], {
        env: { HOME: path.join(root, 'home'), XDG_CACHE_HOME: cache, PATH: `${bin}:${searchPath}`, STUB_WORKER: input.mode },
        extendEnv: true,
        stdin: Stream.fromQueue(stdin),
      }),
    )
    yield* script.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(line => line === 'started'),
      Stream.runHead,
    )
    if (input.closeStdin) yield* Queue.end(stdin)
    const exitCode = Number(yield* script.exitCode)
    const runs = yield* fs.readDirectory(path.join(cache, 'notrecode', 'test-remote', 'runs'))

    return { exitCode, runs }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the worker bootstrap', () => {
  it.live('stops the worker and removes its run folder when the sender goes away', () =>
    Effect.gen(function* () {
      const ended = yield* runBootstrap({ mode: 'run', closeStdin: true })
      assert.notStrictEqual(ended.exitCode, 0, 'a worker stopped by its lost sender is not a clean drain')
      assert.deepEqual(ended.runs, [])
    }),
  )

  it.live('ends with a drained worker while the sender still holds stdin open', () =>
    Effect.gen(function* () {
      const ended = yield* runBootstrap({ mode: 'drain', closeStdin: false })
      assert.strictEqual(ended.exitCode, 0)
      assert.deepEqual(ended.runs, [])
    }),
  )
})
