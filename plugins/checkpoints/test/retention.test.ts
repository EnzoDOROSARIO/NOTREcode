import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { threadsPlugin } from '@notrecode/threads'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { checkpointsCreate, checkpointsList } from '../src/contracts.ts'
import { checkpointsPlugin } from '../src/plugin.ts'
import { asThread, createThread, send, servicesAt } from './harness.ts'

describe('checkpoint retention', () => {
  // The JJ probe spawns `jj` once per capture, like the other checkpoint tests.
  it.live(
    'a thread keeps maxPerThread checkpoints; the blobs only dropped ones used are removed',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        return yield* fs.makeTempDirectory()
      }).pipe(
        Effect.provide(NodeServices.layer),
        Effect.flatMap(root =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const sql = yield* SqlClient.SqlClient
            const kernel = yield* makeKernelWithBus([threadsPlugin, toolsCorePlugin(), checkpointsPlugin({ eachTurn: false, retention: { maxPerThread: 2 } })])
            const thread = yield* createThread(kernel, 'kept', root)
            yield* send(kernel, thread.id, 'hello')
            const created = yield* Effect.forEach(['v1', 'v2', 'v3', 'v4'], content =>
              Effect.andThen(
                fs.writeFileString(path.join(root, 'a.txt'), content),
                kernel.invoke(checkpointsCreate, { threadId: thread.id }).pipe(withInvocation(asThread(thread.id))),
              ),
            )
            const listed = yield* kernel.invoke(checkpointsList, { threadId: thread.id })
            assert.deepStrictEqual(
              listed.map(checkpoint => checkpoint.id),
              [created[3]?.id, created[2]?.id],
            )
            const blobs = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM checkpoint_blobs`
            const files = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM checkpoint_files`
            assert.deepStrictEqual([blobs[0]?.count, files[0]?.count], [2, 2])
          }).pipe(Effect.provide(servicesAt(root))),
        ),
        Effect.orDie,
      ),
    20_000,
  )
})
