import * as NodeServices from '@effect/platform-node/NodeServices'
import { CurrentInvocation, type Invocation, type KernelShape, withInvocation } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Path, Queue, Stream } from 'effect'
import { type MessagePart, type MessagesEvent, messagesSend, messagesWatch, type ThreadsEvent, threadsCreate, threadsWatch } from '../src/contracts.ts'

const temporaryFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'threads.db')
}).pipe(Effect.provide(NodeServices.layer))

/** A fresh SQLite file per test. */
export const database = Layer.unwrap(Effect.map(temporaryFile, filename => node({ filename })))

/** Two independent connections to one fresh file, as two processes sharing a database would have. */
export const twoConnections = Effect.gen(function* () {
  const filename = yield* temporaryFile
  return [yield* Layer.build(node({ filename })), yield* Layer.build(node({ filename }))] as const
})

export const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }
export const bob: Invocation = { participant: { id: 'bob', kind: 'human' }, scope: {}, correlationId: 'corr-bob' }
export const agent: Invocation = {
  participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
  scope: {},
  correlationId: 'corr-run-1',
}

export const text = (value: string): MessagePart => ({ _tag: 'Text', text: value })

export const createThread = (kernel: KernelShape, input: { readonly title: string; readonly project?: string } = { title: 'Fix login' }) =>
  kernel.invoke(threadsCreate, input).pipe(withInvocation(alice))

export const send = (kernel: KernelShape, thread: string, value: string, as: Invocation = alice) =>
  kernel.invoke(messagesSend, { thread, parts: [text(value)] }).pipe(withInvocation(as))

/** Opens a subscription that lives until the test scope closes; returns its first event and a way to take the next ones. */
const open = <A>(stream: Stream.Stream<A, unknown>, as: Invocation) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<A>()
    yield* stream.pipe(
      Stream.provideService(CurrentInvocation, as),
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.forkScoped,
    )
    return { first: yield* Queue.take(events), next: Queue.take(events) }
  })

export const watchMessages = (kernel: KernelShape, input: { readonly thread: string; readonly cursor?: number }, as: Invocation = alice) =>
  open<MessagesEvent>(kernel.stream(messagesWatch, input), as)

export const watchThreads = (kernel: KernelShape, input: { readonly project?: string; readonly includeArchived?: boolean }) =>
  open<ThreadsEvent>(kernel.stream(threadsWatch, input), alice)

export const seqs = (event: MessagesEvent) => (event._tag === 'Snapshot' ? event.messages.map(message => message.seq) : [event.message.seq])

export const texts = (event: MessagesEvent) =>
  (event._tag === 'Snapshot' ? event.messages : [event.message]).flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
