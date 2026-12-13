import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, FileSystem, Fiber, Path, Ref, Result } from 'effect'
import { type SignedBundle, capabilitiesAccept, capabilitiesGrant, hostingExport, hostingImport, resourcesResolve } from '../src/contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { as, messageCounts, startInstallation, text } from './harness.ts'

const allOperations = ['messages.send', 'messages.list', 'messages.watch'] as const

/**
 * A reply that never arrives, in the one place the ordering matters: the new host's import.
 *
 * The `around` runs after the import's implementation committed the thread and the new host record, holds the answer
 * while the test looks at the old host, then dies. The old host sees an answer it cannot decode, which is what a lost
 * reply looks like from its side; it cannot tell that the commit happened.
 */
const lostReply = (options: { readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void>; readonly dropped: Ref.Ref<boolean> }) =>
  definePlugin({
    id: 'fixture-drop-import-reply',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(hostingImport).around({
        name: 'drop-reply',
        wrap: next => (input: SignedBundle) =>
          Effect.gen(function* () {
            yield* next(input)
            if (yield* Ref.getAndSet(options.dropped, true)) return
            yield* Deferred.succeed(options.reached, undefined)
            yield* Deferred.await(options.release)
            return yield* Effect.die(new Error('the import reply is lost on the way back to the old host'))
          }),
      }),
    ]),
  })

describe.concurrent('federation: a hosting move whose import reply is lost', () => {
  it.live('the old host lifts its fence, so the thread lives on both installations and a retry is refused', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-import-fence-' })
      const pathOf = (name: string) => path.join(directory, `${name}.sqlite`)
      const reached = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const dropped = yield* Ref.make(false)
      const a = yield* startInstallation({ databasePath: pathOf('a') })
      const b = yield* startInstallation({ databasePath: pathOf('b') })
      const c = yield* startInstallation({ databasePath: pathOf('c'), plugins: [lostReply({ reached, release, dropped })] })

      const alice = yield* a.participant('alice')
      const bob = yield* b.participant('bob')
      const thread = yield* a.kernel.invoke(threadsCreate, { title: 'lost reply' })
      const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
      const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: allOperations, ttlMs: 60_000 })
      yield* b.kernel.invoke(capabilitiesAccept, invitation)
      yield* b.kernel.invoke(messagesSend, { thread: resource, parts: [text('before move')] }).pipe(as(bob))

      const move = a.kernel.invoke(hostingExport, { resource, to: { installation: c.did, url: c.url }, confirm: true })
      const inFlight = yield* move.pipe(Effect.forkChild)

      // Still inside the push: C has committed, A has not heard back, and A already routes the thread to C.
      yield* Deferred.await(reached)
      const fenced = yield* a.kernel.invoke(resourcesResolve, { resource })
      assert.strictEqual(fenced._tag, 'Remote', 'A fences before it pushes: while the bundle is in flight A already routes the thread to C')
      if (fenced._tag !== 'Remote') return
      assert.deepInclude(fenced.host.record, { installation: c.did, version: 2 })
      assert.strictEqual(yield* messageCounts(pathOf('c')), 1, 'the new host committed the bundle before the reply was lost')

      yield* Deferred.succeed(release, undefined)
      const lost = yield* Effect.result(Fiber.join(inFlight))
      assert.isTrue(Result.isFailure(lost), 'A learns nothing about the commit: the answer never came back')
      if (Result.isSuccess(lost)) return
      assert.strictEqual(lost.failure._tag, 'HostUnreachable')

      // The documented failure path (README Open 3): A lifts the fence, so it is a writer again while C holds the same
      // thread, and there is no two-phase commit to tell A that its bundle was adopted.
      assert.strictEqual((yield* a.kernel.invoke(resourcesResolve, { resource }))._tag, 'Local', 'the fence is lifted after the failure')
      const written = yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('after the lost reply')] }).pipe(as(alice))
      assert.strictEqual(written.seq, 2)
      const onA = yield* a.kernel.invoke(messagesList, { thread: resource })
      assert.deepStrictEqual(
        onA.messages.map(message => [message.seq, message.parts]),
        [
          [1, [text('before move')]],
          [2, [text('after the lost reply')]],
        ],
      )
      const onC = yield* c.kernel.invoke(messagesList, { thread: resource })
      assert.deepStrictEqual(
        onC.messages.map(message => message.seq),
        [1],
        'C keeps exactly the copy it imported: the lost reply never made it write twice',
      )

      // The retry A would try: refused by the new host's own fence, so C is neither duplicated nor rolled back.
      const retry = yield* Effect.result(a.kernel.invoke(hostingExport, { resource, to: { installation: c.did, url: c.url }, confirm: true }))
      assert.isTrue(Result.isFailure(retry), 'the move cannot be retried: C already holds version 2 signed the first time')
      if (Result.isSuccess(retry)) return
      assert.strictEqual(retry.failure._tag, 'InvalidRecord')
      assert.include(retry.failure._tag === 'InvalidRecord' ? retry.failure.reason : '', 'conflicting host records at version 2')
      assert.deepStrictEqual(
        (yield* c.kernel.invoke(messagesList, { thread: resource })).messages.map(message => message.seq),
        [1],
      )
      assert.deepStrictEqual(
        (yield* a.kernel.invoke(messagesList, { thread: resource })).messages.map(message => message.seq),
        [1, 2],
      )

      // One copy on each installation, never one merge: the databases stay separate files.
      assert.strictEqual(yield* messageCounts(pathOf('a')), 2)
      assert.strictEqual(yield* messageCounts(pathOf('b')), 0)
      assert.strictEqual(yield* messageCounts(pathOf('c')), 1)
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )
})
