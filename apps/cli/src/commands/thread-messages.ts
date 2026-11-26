import { agentInterrupt, agentSteer, turnRunKind } from '@maocode/agent-loop/contracts'
import { runsList } from '@maocode/runs/contracts'
import { type Message, messagesList, messagesSend, messagesWatch, threadsGet } from '@maocode/threads/contracts'
import { Duration, Effect, Ref, Stream } from 'effect'
import { type Caller, withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { messageText, type AuthorNames } from '../message-text.ts'
import { Output, render, renderElement } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { readInput } from '../stdin.ts'
import { digestMarkdown, digestThread } from '../thread-digest.ts'

/** Reading and posting messages needs no capability: the core profile, plus plugin files when the installation has any. */
const core = { capabilities: [] } as const

export interface MessagesOptions {
  readonly thread: string
  readonly limit: number | undefined
  readonly cursor: number | undefined
  readonly order: 'asc' | 'desc' | undefined
}

/** One page of a thread's messages; `next` is the `--cursor` of the following page. */
const messages = (target: RemoteTarget, options: MessagesOptions) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const page = yield* caller.invoke(messagesList, {
        thread: options.thread,
        ...(options.limit === undefined ? {} : { limit: options.limit }),
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        ...(options.order === undefined ? {} : { order: options.order }),
      })
      yield* render(
        page,
        Effect.gen(function* () {
          if (page.messages.length === 0) return yield* out.line('no messages on this page.')
          const names = yield* messageText.authorNames(caller, page.messages)
          for (const message of page.messages) yield* out.line(messageText.line(message, names))
          if (page.next !== null)
            yield* out.status(`more messages: mao threads messages ${options.thread} --cursor ${page.next}${options.order === 'desc' ? ' --order desc' : ''}`)
        }),
      )
    }),
  )

/** Posts a message as the configured participant without starting a turn (`mao chat` posts and runs one). */
const send = (target: RemoteTarget, options: { readonly thread: string; readonly text: string }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const text = (yield* readInput(options.text)).trim()
      if (text.length === 0)
        return yield* cliErrors.failure('the message is empty', 'Pass the text as an argument, or - to read it from stdin.', 'invalid_value')
      const message = yield* caller.invoke(messagesSend, { thread: options.thread, parts: [{ _tag: 'Text', text }] })
      yield* render(message, out.line(`${message.seq}\t${message.id}`))
      yield* out.status(`posted; no turn started. \`mao chat ${options.thread} "<text>"\` runs one, \`mao threads steer\` reaches a running one.`)
    }),
  )

/**
 * Follows a thread: what is already there after `--cursor`, then each new message as it is posted. Each line (or JSONL
 * element) is one message whose `seq` is the cursor to resume from; Ctrl-C prints that resume command on stderr.
 * `messages.watch` delivers what this process posts at once; another process (a `mao serve`, a second shell) writes
 * the same database without reaching this process's subscription, so a `messages.list` poll every `pollMs` covers it.
 * Both feed one ordered sink that prints a seq once.
 */
const tail = (options: { readonly thread: string; readonly cursor: number | undefined; readonly pollMs: number; readonly target: RemoteTarget }) =>
  withCaller(options.target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      // Failing fast on an unknown id beats a silent stream that waits forever.
      yield* caller.invoke(threadsGet, { thread: options.thread })
      const seen = yield* Ref.make(options.cursor)
      const names = yield* Ref.make<AuthorNames>(new Map())
      const off = yield* Ref.make(false)
      // A tail prints as messages arrive, so an author's name is resolved the first time it speaks. Without the plugin
      // the first attempt answers the empty map, and no later message pays for another call.
      const named = (message: Message) =>
        Effect.gen(function* () {
          const known = yield* Ref.get(names)
          if (known.has(message.author.id) || (yield* Ref.get(off))) return known
          const resolved = yield* messageText.authorNames(caller, [message])
          if (resolved.size === 0) yield* Ref.set(off, true)
          const merged: AuthorNames = new Map([...known, ...resolved])
          yield* Ref.set(names, merged)
          return merged
        })
      const print = (message: Message) =>
        Effect.gen(function* () {
          const last = yield* Ref.get(seen)
          if (last !== undefined && message.seq <= last) return
          yield* Ref.set(seen, message.seq)
          yield* renderElement(
            message,
            Effect.flatMap(named(message), resolved => out.line(messageText.timedLine(message, resolved))),
          )
        })
      const watched = caller
        .stream(messagesWatch, { thread: options.thread, ...(options.cursor === undefined ? {} : { cursor: options.cursor }) })
        .pipe(Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])))
      const polled = Stream.tick(Duration.millis(options.pollMs)).pipe(
        Stream.mapEffect(() =>
          Effect.flatMap(Ref.get(seen), cursor =>
            caller.invoke(messagesList, { thread: options.thread, limit: 500, ...(cursor === undefined ? {} : { cursor }) }),
          ),
        ),
        Stream.flatMap(page => Stream.fromIterable(page.messages)),
      )
      yield* Stream.merge(watched, polled).pipe(
        Stream.runForEach(print),
        Effect.onInterrupt(() =>
          Effect.flatMap(Ref.get(seen), last =>
            out.status(last === undefined ? 'stopped before any message.' : `stopped; resume with: mao threads tail ${options.thread} --cursor ${last}`),
          ),
        ),
      )
    }),
  )

const activeStates = ['queued', 'running', 'waitingApproval', 'paused'] as const

/** The thread's turn that is still going (running, parked or paused), newest first. */
const activeTurn = (caller: Caller, thread: string) =>
  Effect.gen(function* () {
    yield* caller.invoke(threadsGet, { thread })
    const [run] = yield* caller.invoke(runsList, { threadId: thread, kind: turnRunKind, states: [...activeStates], limit: 1 })
    return run
  })

const noActiveTurn = (thread: string, verb: string) =>
  cliErrors.failure(
    `thread ${thread} has no running turn to ${verb}`,
    `\`mao chat ${thread} "<text>"\` starts a turn; \`mao threads send ${thread} "<text>"\` only posts; \`mao runs list --thread ${thread}\` shows its runs.`,
    'not_found',
  )

/**
 * Posts a message the thread's running turn reads at its next model call (`agent.steer`). Without a running turn it
 * refuses instead of starting one, because a one-shot process would leave a new turn stranded when it exits.
 */
const steer = (target: RemoteTarget, options: { readonly thread: string; readonly text: string; readonly now?: boolean }) =>
  withCaller(target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const text = (yield* readInput(options.text)).trim()
      if (text.length === 0)
        return yield* cliErrors.failure('the message is empty', 'Pass the text as an argument, or - to read it from stdin.', 'invalid_value')
      const run = yield* activeTurn(caller, options.thread)
      if (run === undefined) return yield* noActiveTurn(options.thread, 'steer')
      const mode = options.now === true ? ('now' as const) : ('next-step' as const)
      const steered = yield* caller.invoke(agentSteer, { runId: run.runId, text, mode })
      yield* render(
        steered,
        out.line(
          steered.delivered === 'next-step'
            ? mode === 'now'
              ? `steered run ${steered.runId} (${run.state}) now: the step in flight stops and the next one starts with message seq ${steered.messageSeq}`
              : `steered run ${steered.runId} (${run.state}): message seq ${steered.messageSeq} is read at its next model call`
            : `the turn had ended; message seq ${steered.messageSeq} started run ${steered.runId}`,
        ),
      )
      if (steered.delivered === 'new-run')
        yield* out.status(`follow it with \`mao runs watch ${steered.runId}\`; \`mao runs resume ${steered.runId}\` continues it if this process ended first.`)
    }),
  )

/** Stops the thread's running turn (`agent.interrupt`): a parked or paused one at once, a running one at its next step. */
const interrupt = (target: RemoteTarget, options: { readonly thread: string; readonly reason: string | undefined }) =>
  withCaller(target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const run = yield* activeTurn(caller, options.thread)
      if (run === undefined) return yield* noActiveTurn(options.thread, 'interrupt')
      const stopped = yield* caller.invoke(agentInterrupt, { runId: run.runId, reason: options.reason ?? 'interrupted from the CLI (mao threads interrupt)' })
      yield* render(stopped, out.line(`interrupted run ${stopped.runId}: ${stopped.state}`))
    }),
  )

/** At most this many pages of 500 messages: a digest stays a bounded read. */
const digestPages = 20

/** Reads the whole thread (bounded) and its newest run, then derives the digest without a model call. */
const digest = (target: RemoteTarget, thread: string) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const found = yield* caller.invoke(threadsGet, { thread })
      const readPage = (cursor: number | undefined) => caller.invoke(messagesList, { thread, limit: 500, ...(cursor === undefined ? {} : { cursor }) })
      let page = yield* readPage(undefined)
      const collected: Array<Message> = [...page.messages]
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each page's cursor comes from the previous page
      for (let read = 1; page.next !== null && read < digestPages; read++) {
        page = yield* readPage(page.next)
        collected.push(...page.messages)
      }
      const [run] = yield* caller.invoke(runsList, { threadId: thread, limit: 1 })
      const result = digestThread({ thread: found, messages: collected, run, truncated: page.next !== null })
      // The JSON document keeps participant ids (scripts match on them); the Markdown a person reads names them.
      yield* render(
        result,
        Effect.gen(function* () {
          const names = yield* messageText.authorNames(caller, collected)
          const named = names.size === 0 ? result : digestThread({ thread: found, messages: collected, run, truncated: page.next !== null, names })
          yield* out.line(digestMarkdown(named))
        }),
      )
    }),
  )

/** The thread message commands, grouped so the module has one export. */
export const threadMessages = { messages, send, tail, steer, interrupt, digest }
