import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, type KernelHandleShape, makeKernel, withInvocation } from '@maocode/kernel'
import { inboxPlugin } from '@maocode/inbox'
import { inboxList } from '@maocode/inbox/contracts'
import { runsPlugin } from '@maocode/runs'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { threadsCreate } from '@maocode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { makeAttention } from '../src/attention.ts'

const esc = '\u001b'
const bel = '\u0007'

describe('process terminal notifications', () => {
  it.live('notifies whoever started the process once per escape, from the log end at start, across split writes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'processes-attention-' })
      yield* Effect.provide(body(home), node({ filename: path.join(home, 'mao.db') }))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

const body = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const kernel = yield* makeKernel([threadsPlugin, runsPlugin(), inboxPlugin])
    const person: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr' }
    const thread = yield* kernel.invoke(threadsCreate, { title: 'Dev server' }).pipe(withInvocation(person))
    const alice = { ...person, scope: { thread: thread.id } }
    const handle: KernelHandleShape = { current: Effect.succeed(kernel), ready: Effect.succeed(kernel) }
    const log = path.join(home, 'web.log')
    yield* fs.writeFileString(log, `old ${esc}]9;before start${bel}\n`)
    const attention = yield* makeAttention({ home })
    yield* attention.track({ name: 'web', log }).pipe(withInvocation(alice))

    const append = (text: string) => fs.writeFileString(log, text, { flag: 'a' })
    yield* append(`ready ${esc}]777;notify;Dev server;listening on 5173`)
    assert.strictEqual(yield* attention.scan(handle), 0, 'an unterminated escape waits for the rest')
    yield* append(`${bel}\n${esc}]9;compiled${bel}`)
    assert.strictEqual(yield* attention.scan(handle), 2)
    assert.strictEqual(yield* attention.scan(handle), 0, 'a second pass sends nothing new')

    const inbox = yield* kernel.invoke(inboxList, {}).pipe(withInvocation(alice))
    assert.deepStrictEqual(
      inbox.items.map(item => ({ title: item.title, body: item.body, source: item.source, thread: item.thread })).sort((a, b) => a.body.localeCompare(b.body)),
      [
        { title: 'process web', body: 'compiled', source: { kind: 'process', id: 'web' }, thread: thread.id },
        { title: 'Dev server', body: 'listening on 5173', source: { kind: 'process', id: 'web' }, thread: thread.id },
      ],
    )
    const reopened = yield* makeAttention({ home })
    yield* append(`${esc}]9;after restart${bel}`)
    assert.strictEqual(yield* reopened.scan(handle), 1, 'the cursor survives a new plugin instance')
  })
