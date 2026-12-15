import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { inboxWatch, notificationsSend } from '@notrecode/inbox'
import { localParticipant } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Queue, type Scope, Stream } from 'effect'
import { agentEvents, agentRun, isAgentProgress } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

/** Every event of `stream`, in a queue the test takes from; the subscription lives until the test scope closes. */
const collect = <A, E>(stream: Stream.Stream<A, E>) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<A>()
    yield* stream.pipe(
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.forkScoped,
    )

    return events
  })

const takeUntil = <A>(queue: Queue.Queue<A>, done: (value: A) => boolean) =>
  Effect.gen(function* () {
    const seen: Array<A> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- events arrive one at a time, in order
    while (true) {
      const value = yield* Queue.take(queue)
      seen.push(value)
      if (done(value)) return seen
    }
  })

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

describe('event bus across runtimes', () => {
  // Two runtimes boot on one home (migrations, built-ins, recovery) and a scripted turn runs: well above the 2 s default.
  live(
    'two runtimes on one SQLite home with events.backend sqlite see each other’s messages, agent events and inbox rows',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ events: { backend: 'sqlite', pollIntervalMs: 10 } }))
        const turns = [() => ({ text: ['Hello ', 'from A.'], usage: { inputTokens: 5, outputTokens: 3 } })]
        const options = { home: dirs.home, workspace: dirs.workspace, agentLoop: { defaultModel: model }, turns }
        yield* session(
          options,
          Effect.gen(function* () {
            const serve = yield* Kernel
            yield* session(
              options,
              Effect.scoped(
                Effect.gen(function* () {
                  const cli = yield* Kernel
                  const thread = yield* serve.invoke(threadsCreate, { title: 'shared' })
                  const messages = yield* collect(cli.stream(messagesWatch, { thread: thread.id }))
                  const agent = yield* collect(
                    cli.stream(agentEvents, { threadId: thread.id }).pipe(
                      Stream.filter(isAgentProgress),
                      Stream.map(delivery => delivery.event),
                    ),
                  )
                  const inbox = yield* collect(cli.stream(inboxWatch, { status: 'all' }))
                  assert.strictEqual((yield* Queue.take(messages))._tag, 'Snapshot')
                  assert.strictEqual((yield* Queue.take(inbox))._tag, 'Snapshot')

                  yield* serve.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Say hello' }] })
                  yield* serve.invoke(agentRun, { threadId: thread.id, wait: true })
                  yield* serve.invoke(notificationsSend, { participant: { ...localParticipant, installation: null }, title: 'From serve', body: 'done' })

                  const progress = yield* takeUntil(agent, event => event._tag === 'TurnFinished')
                  const text = progress.flatMap(event => (event._tag === 'TextDelta' ? [event.delta] : [])).join('')
                  assert.strictEqual(text, 'Hello from A.')
                  const deltas = yield* takeUntil(messages, event => event._tag === 'Delta' && event.message.author.kind === 'agent')
                  assert.deepStrictEqual(
                    deltas.map(event => (event._tag === 'Delta' ? event.message.seq : -1)),
                    [1, 2],
                  )
                  const rows = yield* takeUntil(inbox, event => event._tag === 'Upserted' && event.item.title === 'From serve')
                  assert.isTrue(rows.length >= 1)
                }),
              ),
            )
          }),
        )
      }),
    10_000,
  )
})
