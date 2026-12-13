import { type AgentEvent, agentEvents, agentRun, isAgentProgress } from '@notrecode/agent-loop/contracts'
import type { RunState } from '@notrecode/runs/contracts'
import { type Message, messagesList, messagesSend, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Duration, Effect, Fiber, Ref, Stream } from 'effect'
import type { Connection } from './connection.ts'

/** A live agent event (text deltas, tool calls, approvals) or a message the turn stored in the thread. */
export type ChatEvent = AgentEvent | { readonly _tag: 'Message'; readonly message: Message }

export interface ChatOptions {
  readonly onEvent?: (event: ChatEvent) => void
  /** A configured agent id; default: the installation's default agent. */
  readonly agent?: string
  readonly model?: string
  /** Title for a `'new'` thread; default: the first line of the text, cut to 80 characters. */
  readonly title?: string
  /**
   * How long to wait, after the run returns, for live events still in flight (remote channel). Messages are never
   * lost: they are read from the thread. Default 2 seconds.
   */
  readonly drain?: Duration.Input
}

export interface ChatResult {
  readonly threadId: string
  readonly runId: string
  readonly state: RunState
  /** The text of the last reply message: what a script usually wants. */
  readonly text: string
  /** Every message stored after the prompt, in order (replies, tool calls, tool results). */
  readonly messages: ReadonlyArray<Message>
}

const titleOf = (text: string) => (text.split('\n')[0] ?? '').trim().slice(0, 80) || 'Chat'

const textOf = (message: Message) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('')

/** Every message after `cursor`, across pages. */
const messagesAfter = (connection: Connection, thread: string, cursor: number) =>
  Effect.gen(function* () {
    const collected: Array<Message> = []
    let next: number | null = cursor
    while (next !== null) {
      const page: typeof messagesList.output.Type = yield* connection.invoke(messagesList, { thread, cursor: next, limit: 500 })
      collected.push(...page.messages)
      next = page.next
    }

    return collected
  })

/**
 * Posts `text` to a thread (or a new one), runs the agent on it and returns the final reply, streaming progress to
 * `onEvent`: the SDK's `query()`. The result is read from the thread, so it is complete even when live events were missed.
 */
export const chatEffect = (connection: Connection, target: string | 'new', text: string, options: ChatOptions = {}) =>
  Effect.gen(function* () {
    const threadId = target === 'new' ? (yield* connection.invoke(threadsCreate, { title: options.title ?? titleOf(text) })).id : target
    const prompt = yield* connection.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] })
    const emit = options.onEvent
    const live = emit === undefined ? undefined : yield* follow(connection, threadId, prompt.seq, emit)
    const run = yield* connection.invoke(agentRun, {
      threadId,
      wait: true,
      ...(options.agent === undefined ? {} : { agent: options.agent }),
      ...(options.model === undefined ? {} : { model: options.model }),
    })
    const messages = (yield* messagesAfter(connection, threadId, prompt.seq)).filter(message => message.author.id !== prompt.author.id)
    if (live !== undefined) yield* live.finish(messages.at(-1)?.seq ?? prompt.seq, options.drain ?? Duration.seconds(2))

    const reply = messages.findLast(message => textOf(message).length > 0)
    return { threadId, runId: run.runId, state: run.state, text: reply === undefined ? '' : textOf(reply), messages } satisfies ChatResult
  })

/**
 * Subscribes to the turn's live events and the thread's messages before the run starts. `finish` waits until the
 * message watch reached the last stored seq (exact: the watch resumes from the prompt's seq) and the event stream saw
 * `TurnFinished`, bounded by `drain`, then stops both.
 */
const follow = (connection: Connection, threadId: string, after: number, emit: (event: ChatEvent) => void) =>
  Effect.gen(function* () {
    const events = yield* connection.stream(agentEvents, { threadId }).pipe(
      Stream.filter(isAgentProgress),
      Stream.map(delivery => delivery.event),
      Stream.takeUntil(event => event._tag === 'TurnFinished'),
      Stream.runForEach(event => Effect.sync(() => emit(event))),
      Effect.forkChild({ startImmediately: true }),
    )
    const seen = yield* Ref.make(after)
    const target = yield* Ref.make(Number.POSITIVE_INFINITY)
    const caughtUp = yield* Deferred.make<void>()
    const check = Effect.flatMap(Effect.all([Ref.get(seen), Ref.get(target)]), ([last, wanted]) =>
      last >= wanted ? Deferred.succeed(caughtUp, undefined) : Effect.void,
    )
    const watch = yield* connection.stream(messagesWatch, { thread: threadId, cursor: after }).pipe(
      Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])),
      Stream.runForEach(message =>
        Effect.gen(function* () {
          emit({ _tag: 'Message', message })
          yield* Ref.update(seen, last => Math.max(last, message.seq))
          yield* check
        }),
      ),
      Effect.forkChild({ startImmediately: true }),
    )

    const finish = (lastSeq: number, drain: Duration.Input) =>
      Effect.gen(function* () {
        yield* Ref.set(target, lastSeq)
        yield* check
        yield* Effect.all([Deferred.await(caughtUp), Fiber.join(events)], { concurrency: 'unbounded', discard: true }).pipe(Effect.timeoutOption(drain))
        yield* Fiber.interrupt(watch)
        yield* Fiber.interrupt(events)
      }).pipe(Effect.ignore)
    return { finish }
  })
