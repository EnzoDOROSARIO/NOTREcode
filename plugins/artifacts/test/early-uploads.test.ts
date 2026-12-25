import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { readFiles, uploadAttachments } from '@notrecode/threads/web/attachment-io'
import { earlyDrops } from '@notrecode/threads/web/attachments'
import { SceneKernel } from '@notrecode/ui-scenes/kernel'
import { attachmentReads } from '@notrecode/web-plugin/attachment-reads'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { Deferred, Effect, Fiber, Predicate, Queue, SubscriptionRef } from 'effect'
import { TestClock } from 'effect/testing'
import { artifactsGet, artifactsList, artifactsPut, artifactsPutPart } from '../src/contracts.ts'
import { alice, artifactsKernel, scratch } from './harness.ts'

/** What stands between the page and the server, in front of every file and part, and behind its answer. */
interface Crossing {
  before: Effect.Effect<void, unknown>
  after: Effect.Effect<void, unknown>
}

/**
 * The composer's own upload code against the real store, called in process: what the page asks for while a message is
 * written, and what the server keeps of it. `calls` holds each request as `operation what-it-carried`, once answered.
 */
const page = Effect.fnUntraced(function* (input: { readonly uploadEarly?: boolean } = {}) {
  const kernel = yield* artifactsKernel({ scratch: yield* scratch })
  const scene = yield* SceneKernel.make({
    scene: 'early-uploads',
    fixtures: [{ operation: 'config.get', reply: { ok: true, output: { settings: input.uploadEarly === undefined ? [] : [{ value: input.uploadEarly }] } } }],
  })
  const link = yield* SubscriptionRef.make<ConnectionStatus>('connected')
  const client = { ...scene.client, status: SubscriptionRef.changes(link) }
  const wire: Crossing = { before: Effect.void, after: Effect.void }
  const crossing = <A, E, R>(call: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => wire.before).pipe(
      Effect.andThen(call),
      Effect.tap(() => wire.after),
    )
  const calls = yield* Queue.unbounded<string>()
  const before = attachmentReads.of()
  yield* Effect.addFinalizer(() => Effect.sync(() => attachmentReads.provide(before)))
  attachmentReads.provide({
    ...before,
    put: (_client, put) =>
      kernel.invoke(artifactsPut, put).pipe(withInvocation(alice), Effect.ensuring(Queue.offer(calls, 'upload' in put ? 'put upload' : 'put file')), crossing),
    putPart: (_client, part) =>
      kernel
        .invoke(artifactsPutPart, part)
        .pipe(withInvocation(alice), Effect.ensuring(Queue.offer(calls, part.base64 !== '' ? 'part' : part.offset === 0 ? 'drop' : 'renew')), crossing),
  })
  const attach = Effect.fnUntraced(function* (text: string) {
    const read = yield* readFiles(client, [new File([text], 'note.txt', { type: 'text/plain' })])
    const file = read.items[0]
    assert.isDefined(file)

    return file
  })
  /** How many files the server had, as the send heard it. */
  const heard: Array<number> = []
  const send = (files: Parameters<typeof uploadAttachments>[1]['files']) =>
    uploadAttachments(client, { threadId: 't1', files, correlationId: '', onStored: stored => Effect.sync(() => heard.push(stored)) })
  const stored = kernel.invoke(artifactsList, {}).pipe(
    withInvocation(alice),
    Effect.map(list => list.artifacts.length),
  )
  const textOf = (uri: string) =>
    kernel.invoke(artifactsGet, { id: uri.slice('artifact:'.length), include: 'text' }).pipe(
      withInvocation(alice),
      Effect.map(read => read.text),
    )

  return { calls, attach, send, heard, stored, textOf, wire, link }
})

describe('a file attached while the message is still being written', () => {
  it.effect('goes to the server at once, is stored nowhere, and the send only names it', () =>
    Effect.gen(function* () {
      const { calls, attach, send, stored, textOf } = yield* page()
      const file = yield* attach('a pasted note')
      assert.strictEqual(yield* Queue.take(calls), 'part')
      assert.strictEqual(yield* stored, 0, 'nothing is stored before the send')
      const [part] = yield* send([file])
      assert.deepStrictEqual(yield* Queue.takeAll(calls), ['put upload'])
      assert.strictEqual(part?.name, 'note.txt')
      assert.strictEqual(yield* textOf(part?.uri ?? ''), 'a pasted note')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a send right after the paste waits for the bytes on their way and brings them once', () =>
    Effect.gen(function* () {
      const { calls, attach, send, textOf } = yield* page()
      const [part] = yield* send([yield* attach('sent at once')])
      assert.deepStrictEqual(yield* Queue.takeAll(calls), ['part', 'put upload'])
      assert.strictEqual(yield* textOf(part?.uri ?? ''), 'sent at once')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('each file counts once, also one the server let go of and is sent again', () =>
    Effect.gen(function* () {
      const { attach, send, heard } = yield* page()
      const held = yield* attach('held by the server')
      const early = yield* attach('forgotten by the server')
      // The bytes of an upload the server never heard of: the send brings the file itself.
      const forgotten = { ...early, upload: 'an-upload-from-before-the-restart' }
      const { name, mediaType, size, dataUrl } = early
      yield* send([held, forgotten, { name, mediaType, size, dataUrl }])
      assert.deepStrictEqual(heard, [1, 2, 3])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('taken out of the draft, it leaves nothing on the server', () =>
    Effect.gen(function* () {
      const { calls, attach, send, stored } = yield* page()
      const file = yield* attach('never mind')
      assert.strictEqual(yield* Queue.take(calls), 'part')
      assert('upload' in file, 'its bytes went ahead')
      earlyDrops.get(file.upload)?.()
      assert.strictEqual(yield* Queue.take(calls), 'drop')
      assert.strictEqual(yield* stored, 0)
      // Put back after all (an undo, a retry), the file itself goes with the message.
      yield* send([file])
      assert.deepStrictEqual(yield* Queue.takeAll(calls), ['put file'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('stays held while a long message is written, and is let go when the draft is left alone', () =>
    Effect.gen(function* () {
      const { calls, attach, send } = yield* page()
      const long = yield* attach('ten minutes of writing')
      assert.strictEqual(yield* Queue.take(calls), 'part')
      for (let minute = 0; minute < 10; minute++) {
        yield* TestClock.adjust('1 minute')
        assert.strictEqual(yield* Queue.take(calls), 'renew')
      }
      yield* send([long])
      assert.deepStrictEqual(yield* Queue.takeAll(calls), ['put upload'])

      const left = yield* attach('left overnight')
      assert.strictEqual(yield* Queue.take(calls), 'part')
      for (let minute = 0; minute < 15; minute++) {
        yield* TestClock.adjust('1 minute')
        assert.strictEqual(yield* Queue.take(calls), 'renew')
      }
      assert.strictEqual(yield* Queue.take(calls), 'drop')
      yield* TestClock.adjust('1 hour')
      yield* send([left])
      assert.deepStrictEqual(yield* Queue.takeAll(calls), ['put file'], 'no renewal after it was let go')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('goes with the message when `artifacts.uploadEarly` is off', () =>
    Effect.gen(function* () {
      const { calls, attach, send } = yield* page({ uploadEarly: false })
      yield* send([yield* attach('later')])
      const seen = yield* Queue.takeAll(calls)
      assert.deepStrictEqual(seen, ['put file'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('files that stop moving', () => {
  const plain = (text: string) => ({ name: 'note.txt', mediaType: 'text/plain', size: text.length, dataUrl: `data:text/plain;base64,${btoa(text)}` })
  const lost = Effect.suspend(() => Effect.fail({ _tag: 'Disconnected', message: 'the connection dropped' }))
  /** Lets a send that was just started, or told of its connection, get to where only the clock moves it on. */
  const settled = Effect.repeat(Effect.yieldNow, { times: 100 })
  const tagOf = (error: unknown) => (Predicate.hasProperty(error, '_tag') ? error._tag : error)

  it.effect('a server that never answers one ends the send after thirty seconds, and the next send goes at once', () =>
    Effect.gen(function* () {
      const { calls, attach, send, stored, wire } = yield* page()
      wire.before = Effect.never
      // Its bytes went ahead and got no answer either: the next send does not wait for them.
      const files = [yield* attach('first'), plain('second')]
      const dead = yield* Effect.forkChild(Effect.flip(send(files)))
      yield* settled
      yield* TestClock.adjust('29 seconds')
      assert.isUndefined(dead.pollUnsafe())
      yield* TestClock.adjust('1 second')
      assert.strictEqual(tagOf(yield* Fiber.join(dead)), 'UploadStalled')
      wire.before = Effect.void
      assert.lengthOf(yield* send(files), 2)
      assert.strictEqual(yield* stored, 2)
      assert.notInclude(yield* Queue.takeAll(calls), 'put upload')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a slow uplink that keeps moving is left alone, however long it takes', () =>
    Effect.gen(function* () {
      const { send, heard, wire } = yield* page({ uploadEarly: false })
      const passes = yield* Queue.unbounded<void>()
      wire.before = Queue.take(passes)
      const slow = yield* Effect.forkChild(send(['one', 'two', 'three', 'four'].map(plain)))
      yield* settled
      for (let file = 1; file <= 4; file++) {
        yield* TestClock.adjust('25 seconds')
        assert.isUndefined(slow.pollUnsafe())
        yield* Queue.offer(passes, undefined)
        while (heard.length < file) yield* Effect.yieldNow
      }
      assert.lengthOf(yield* Fiber.join(slow), 4)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a page that knows it is offline waits as long as that lasts, then the files go on and are stored once', () =>
    Effect.gen(function* () {
      const { send, stored, wire, link } = yield* page({ uploadEarly: false })
      const reached = yield* Deferred.make<void>()
      const back = yield* Deferred.make<void>()
      // The server stored it, and its answer went with the connection.
      wire.after = Effect.gen(function* () {
        wire.before = Deferred.await(back)
        wire.after = Effect.void
        yield* SubscriptionRef.set(link, 'reconnecting')
        yield* Deferred.succeed(reached, undefined)
        yield* lost
      })
      const cut = yield* Effect.forkChild(send([plain('on the train')]))
      yield* Deferred.await(reached)
      yield* TestClock.adjust('10 minutes')
      assert.isUndefined(cut.pollUnsafe())
      yield* SubscriptionRef.set(link, 'connected')
      yield* Deferred.succeed(back, undefined)
      assert.lengthOf(yield* Fiber.join(cut), 1)
      assert.strictEqual(yield* stored, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a connection that goes each time a file is tried ends the send at the third time', () =>
    Effect.gen(function* () {
      const { send, wire, link } = yield* page({ uploadEarly: false })
      wire.before = Effect.never
      const dead = yield* Effect.forkChild(Effect.flip(send([plain('too much for this uplink')])))
      for (let drop = 1; drop <= 3; drop++) {
        yield* settled
        yield* TestClock.adjust('20 seconds')
        assert.isUndefined(dead.pollUnsafe(), `before drop ${String(drop)}`)
        yield* SubscriptionRef.set(link, 'reconnecting')
        yield* settled
        if (drop < 3) yield* SubscriptionRef.set(link, 'connected')
      }
      assert.strictEqual(tagOf(yield* Fiber.join(dead)), 'UploadStalled')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
