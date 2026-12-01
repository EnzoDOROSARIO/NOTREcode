import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { CurrentInvocation, type Invocation, type KernelShape, withInvocation } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { threadsPlugin } from '@maocode/threads'
import { type MessagePart, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Queue, Stream } from 'effect'
import { type MembersPluginOptions, makeMembersPlugin } from '../src/plugin.ts'

/** A fresh SQLite file per test. */
export const database = temporaryDatabase('members.db')

const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })

/** `root` owns the installation (the configured local participant); the others reach it with server tokens. */
export const root = as('root')
export const alice = as('alice')
export const bob = as('bob')
export const carol = as('carol')
export const dave = as('dave')

export const text = (value: string): MessagePart => ({ _tag: 'Text', text: value })

export const membersKernel = (options: MembersPluginOptions = {}) => makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'], ...options })])

export const createThread = (kernel: KernelShape, who: Invocation, title = 'Fix login') => kernel.invoke(threadsCreate, { title }).pipe(withInvocation(who))

export const send = (kernel: KernelShape, thread: string, who: Invocation, value = 'hello') =>
  kernel.invoke(messagesSend, { thread, parts: [text(value)] }).pipe(withInvocation(who))

/** Opens a subscription that lives until the test scope closes; a stream failure fails the next `take`. */
export const open = <A, E>(stream: Stream.Stream<A, E>, who: Invocation) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<A, E>()
    yield* stream.pipe(
      Stream.provideService(CurrentInvocation, who),
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.catch(error => Queue.fail(events, error)),
      Effect.forkScoped,
    )
    return { take: Queue.take(events) }
  })
