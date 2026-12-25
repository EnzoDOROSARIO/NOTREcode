import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { sideChatPanel } from './ui-metadata.ts'
import { agentRun, ThreadModelRoute } from '@notrecode/agent-loop/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { processState } from '@notrecode/kernel/process-state'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { resolveSetting } from '@notrecode/runtime-contracts/config-resolve'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { type Migration, migrate } from '@notrecode/storage'
import { type Message, messagesList, messagesSend, type Thread, threadsCreate, threadsGet, threadsLink, threadsPurge } from '@notrecode/threads/contracts'
import { Clock, Effect, Option, Schema, Semaphore } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  operations,
  type SideChat,
  SideChatFailure,
  SideChatRefused,
  sideChatAskExtension,
  sideChatLinkKind,
  sideChatNoteExtension,
  threadsSideAsk,
  threadsSideOpen,
  threadsSidePromote,
} from './contracts.ts'
import { SideChatText } from './context.ts'
import { makeSideChatStore } from './store.ts'

export interface SideChatOptions {
  /** How much of the parent transcript one ask carries, in characters. Default 12 000. */
  readonly transcriptChars?: number
  /** How many of the parent's newest messages one ask reads. Default 40. */
  readonly transcriptMessages?: number
  /** One message keeps at most this many characters in the context. Default 1 500. */
  readonly transcriptLineChars?: number
}

const defaultTranscriptChars = 12_000
const defaultTranscriptMessages = 40
const defaultTranscriptLineChars = 1_500
/** Every message of a side chat fits one page: a side chat is a question and its answer, not a long thread. */
const sideChatPage = 200

/** One page of a thread's messages, newest first: what `messages.list` returns for a `desc` read. */
interface SideChatPage {
  readonly messages: ReadonlyArray<Message>
  readonly next: number | null
}

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-side-chats',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`CREATE TABLE side_chats (
          parent_thread TEXT PRIMARY KEY,
          side_thread TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          parent_seq INTEGER NOT NULL DEFAULT 0
        )`,
        sql`CREATE INDEX side_chats_side ON side_chats (side_thread)`,
      ),
    ),
  },
]

/**
 * What a side chat's turn runs on when it picked nothing itself: its parent thread's route, else its parent's model.
 * A side chat never starts on a model nobody chose (plans/09-decisions.md).
 */
const parentChoice = Effect.fn('side chat parent choice')(function* (input: { readonly sideChat: string; readonly parent: string }) {
  const turn = { threadId: input.sideChat }
  const own = yield* resolveSetting({ key: 'agent-loop.modelRoute', threadId: input.sideChat, schema: ThreadModelRoute, threadOnly: true })
  const ownModel = yield* resolveSetting({ key: 'agent-loop.defaultModel', threadId: input.sideChat, schema: Schema.String, threadOnly: true })
  if (Option.isSome(own) || Option.isSome(ownModel)) return turn
  const route = yield* resolveSetting({ key: 'agent-loop.modelRoute', threadId: input.parent, schema: ThreadModelRoute, threadOnly: true })
  if (Option.isSome(route)) return { ...turn, route: route.value }
  const model = yield* resolveSetting({ key: 'agent-loop.defaultModel', threadId: input.parent, schema: Schema.String, threadOnly: true })

  return Option.isSome(model) ? { ...turn, model: model.value } : turn
})

/** One side chat per parent means one opener at a time: the read-then-create must not race inside this process. */
const locks = processState({ key: '@notrecode/side-chat/plugin#locks', make: () => new WeakMap<SqlClient.SqlClient, Semaphore.Semaphore>() })

const lockFor = Effect.fn('lock for')(function* (sql: SqlClient.SqlClient) {
  const existing = locks.get(sql)
  if (existing !== undefined) return existing
  const created = yield* Semaphore.make(1)

  locks.set(sql, created)
  return created
})

/** The side chat's own title keeps the parent's words, so a thread list shows what it is about. */
const sideChatTitle = (parentTitle: string): string => `Side chat · ${parentTitle.slice(0, 180)}`

/**
 * The side chat about a thread: a child thread that reads the parent's transcript as read-only context. The panel, the
 * CLI, the TUI and an agent all reach the same three operations; nothing here ever posts into the parent.
 */
export const sideChatPlugin = (options: SideChatOptions = {}) =>
  definePlugin({
    id: 'side-chat',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'side-chat', migrations })
      const store = makeSideChatStore(sql)
      const lock = yield* lockFor(sql)
      const transcriptChars = options.transcriptChars ?? defaultTranscriptChars
      const transcriptMessages = options.transcriptMessages ?? defaultTranscriptMessages
      const transcriptLineChars = options.transcriptLineChars ?? defaultTranscriptLineChars

      const parentThread = (kernel: KernelShape, threadId: string) =>
        kernel.invoke(threadsGet, { thread: threadId }).pipe(
          Effect.catchTag('ThreadNotFound', () =>
            Effect.fail(new SideChatRefused({ message: `no thread ${threadId}`, hint: 'Open the thread first; `notre threads list` prints the ids.' })),
          ),
          Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
        )

      /**
       * Whether a stored side thread still exists. Only a definitive not-found retires the link: a rejection, an access
       * error or a storage failure leaves the stored link alone, so a failure never costs a side chat that is still there.
       */
      const sideThreadExists = (kernel: KernelShape, sideThread: string) =>
        kernel.invoke(threadsGet, { thread: sideThread }).pipe(
          Effect.as(true),
          Effect.catchTag('ThreadNotFound', () => Effect.succeed(false)),
          Effect.catchTag('ThreadsStorageFailure', () => Effect.succeed(true)),
        )

      /** The parent's side chat, opening it on first use and reusing it afterwards. */
      const sideChatOf = (kernel: KernelShape, parent: Thread) =>
        Effect.gen(function* () {
          const existing = yield* store.of(parent.id)
          if (existing !== undefined) {
            const alive = yield* sideThreadExists(kernel, existing.sideThread)
            if (alive)
              return {
                threadId: existing.sideThread,
                parentThreadId: parent.id,
                title: sideChatTitle(parent.title),
                created: false,
                parentSeq: existing.parentSeq,
              } satisfies SideChat
            // The child thread was purged out from under the link: forget it, then open a fresh side chat below.
            yield* store.forget([existing.sideThread])
          }
          const title = sideChatTitle(parent.title)
          const project = parent.project === null ? {} : { project: parent.project }
          const thread = yield* kernel.invoke(threadsCreate, { title, notifyCreator: false, parent: parent.id, ...project }).pipe(
            Effect.catchTag('ThreadParentRefused', error =>
              Effect.fail(
                new SideChatRefused({
                  message: error.message,
                  hint: `Send that thread a message instead: agents.send with to: "thread:${parent.id}". A side chat opens about your own thread only.`,
                }),
              ),
            ),
            Effect.catchTag('ThreadProjectUnavailable', error =>
              Effect.fail(
                new SideChatFailure({
                  message: error.message,
                  hint: 'Create the side chat from the machine that holds that project, or open one for a thread without a project.',
                }),
              ),
            ),
          )
          yield* store.record({ parentThread: parent.id, sideThread: thread.id, at: yield* Clock.currentTimeMillis })
          yield* kernel.invoke(threadsLink, { threadId: thread.id, parentId: parent.id, kind: sideChatLinkKind }).pipe(
            Effect.catchTag('ThreadNotFound', () => Effect.logDebug(`side chat ${thread.id}: its parent vanished before the link was recorded`)),
            // Not reached: the create above asked the same question.
            Effect.catchTag('ThreadParentRefused', error => Effect.fail(new SideChatRefused({ message: error.message, hint: error.hint }))),
            Effect.catchTag('ThreadLinkCycle', () => Effect.logDebug(`side chat ${thread.id}: the link cycled, so the side chat hangs under no parent`)),
            Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
          )

          return { threadId: thread.id, parentThreadId: parent.id, title: thread.title, created: true, parentSeq: 0 } satisfies SideChat
        }).pipe(Semaphore.withPermit(lock))

      const open = contribute(threadsSideOpen).impl({
        name: 'side-chat',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* parentThread(kernel, input.thread)
            const sideChat = yield* sideChatOf(kernel, parent)
            // The newest page, oldest first: past one page the answers people care about are the last ones, not the first.
            const page = yield* kernel.invoke(messagesList, { thread: sideChat.threadId, order: 'desc', limit: sideChatPage }).pipe(
              Effect.catchTag('ThreadNotFound', () =>
                Effect.fail(new SideChatRefused({ message: `the side chat's thread ${sideChat.threadId} is gone`, hint: 'Open the side chat again.' })),
              ),
              Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
            )

            return { sideChat, messages: [...page.messages].reverse() }
          }),
      })

      const ask = contribute(threadsSideAsk).impl({
        name: 'side-chat',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* parentThread(kernel, input.thread)
            const sideChat = yield* sideChatOf(kernel, parent)
            const page = yield* kernel
              .invoke(messagesList, { thread: parent.id, order: 'desc', limit: transcriptMessages })
              .pipe(Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))))
            const parentSeq = page.messages[0]?.seq ?? 0
            const text = SideChatText.transcript({
              parent: { threadId: parent.id, title: parent.title },
              messages: [...page.messages].reverse(),
              question: input.text,
              maxChars: transcriptChars,
              maxLineChars: transcriptLineChars,
            })
            const message = yield* kernel
              .invoke(messagesSend, {
                thread: sideChat.threadId,
                parts: [
                  { _tag: 'Text', text },
                  { _tag: 'Extension', kind: sideChatAskExtension, data: { parentThreadId: parent.id, parentSeq } },
                ],
              })
              .pipe(
                Effect.catchTag('ThreadNotFound', () =>
                  Effect.fail(new SideChatRefused({ message: `the side chat's thread ${sideChat.threadId} is gone`, hint: 'Open the side chat again.' })),
                ),
                Effect.catchTag('ThreadArchived', () =>
                  Effect.fail(
                    new SideChatRefused({
                      message: `the side chat's thread ${sideChat.threadId} is archived`,
                      hint: 'Unarchive it (`notre threads unarchive <id>`), then ask again.',
                    }),
                  ),
                ),
                Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
                Effect.catchTag('MessageAttachmentFailed', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
              )
            yield* store.markRead({ parentThread: parent.id, seq: parentSeq })
            // A side chat answers on its own route once it has one, else on the route or model its parent thread picked.
            const routed = yield* parentChoice({ sideChat: sideChat.threadId, parent: parent.id })
            const turn = input.wait === undefined ? routed : { ...routed, wait: input.wait }
            const run = yield* kernel.invoke(agentRun, turn).pipe(
              Effect.catchTag('AgentModelMissing', () =>
                Effect.fail(
                  new SideChatRefused({
                    message: 'no model is configured for the side chat, so the question was recorded without an answer',
                    hint: 'Configure a model account (`notre models list`) or pass `plugins.builtin.models`, then ask again.',
                  }),
                ),
              ),
              Effect.catchTag('TurnRouteMissing', error =>
                Effect.fail(
                  new SideChatRefused({ message: 'the side chat has no model to answer on, so the question was recorded without an answer', hint: error.hint }),
                ),
              ),
              Effect.catchTag('TurnRouteLost', error =>
                Effect.fail(
                  new SideChatRefused({
                    message: 'the model the side chat remembers cannot run, so the question was recorded without an answer',
                    hint: error.hint,
                  }),
                ),
              ),
              Effect.catchTag('AgentNotFound', error =>
                Effect.fail(new SideChatRefused({ message: error.hint, hint: 'Pick an agent with `notre agents list`, then ask again.' })),
              ),
              Effect.catchTag('NothingToRun', () =>
                Effect.fail(new SideChatFailure({ message: 'the side chat had no pending message to run', hint: 'Ask again.' })),
              ),
              Effect.catchTag('ThreadArchived', () =>
                Effect.fail(new SideChatRefused({ message: 'the side chat was archived before its turn started', hint: 'Unarchive it, then ask again.' })),
              ),
              Effect.catchTag('ThreadNotFound', () =>
                Effect.fail(new SideChatFailure({ message: 'the side chat vanished before its turn started', hint: 'Open the side chat again.' })),
              ),
              Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
              Effect.catchTag('AgentLoopFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
              Effect.catchTag('MessageAttachmentFailed', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
            )

            return {
              sideChat: { ...sideChat, parentSeq: Math.max(sideChat.parentSeq, parentSeq) },
              messageId: message.id,
              runId: run.runId,
              state: run.state,
            }
          }),
      })

      /**
       * One message of the side chat, by id: the answer a person chose to promote. The read starts at the newest page,
       * where the answer people promote lives, and pages back so an answer older than one page is still found.
       */
      const sideChatMessage = (kernel: KernelShape, sideThread: string, messageId: string) =>
        Effect.gen(function* () {
          /** The side chat's messages newest first, from `cursor` back. */
          const pageFrom = (cursor?: number) =>
            cursor === undefined
              ? kernel.invoke(messagesList, { thread: sideThread, order: 'desc', limit: sideChatPage })
              : kernel.invoke(messagesList, { thread: sideThread, order: 'desc', limit: sideChatPage, cursor })
          let cursor: number | undefined = undefined
          let message: Message | undefined = undefined
          while (message === undefined) {
            const page: SideChatPage = yield* pageFrom(cursor).pipe(
              Effect.catchTag('ThreadNotFound', () =>
                Effect.fail(new SideChatRefused({ message: `the side chat's thread ${sideThread} is gone`, hint: 'Open the side chat again.' })),
              ),
              Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
            )
            message = page.messages.find(candidate => candidate.id === messageId)
            if (page.next === null) break
            cursor = page.next
          }
          if (message !== undefined) return message
          return yield* new SideChatRefused({
            message: `${messageId} is not a message of the side chat about that thread`,
            hint: 'Promote an answer the side-chat panel shows; only that thread’s own side chat can be copied over.',
          })
        })

      const promote = contribute(threadsSidePromote).impl({
        name: 'side-chat',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* parentThread(kernel, input.thread)
            const record = yield* store.of(parent.id)
            if (record === undefined)
              return yield* new SideChatRefused({
                message: `${parent.id} has no side chat`,
                hint: 'Open the side chat about that thread first (`notre threads side open <id>`).',
              })
            // The same id twice is one answer in the note, in the place it was first named.
            const messageIds = [...new Set(input.messageIds)]
            const messages = yield* Effect.forEach(messageIds, messageId => sideChatMessage(kernel, record.sideThread, messageId))
            // Every id is checked before the one send below: a note is never half posted.
            const answers: Array<string> = []
            for (const message of messages) {
              // The question's stored text is the whole wrapped parent transcript: promoting it would paste that back.
              if (message.author.kind === 'human' || message.parts.some(part => part._tag === 'Extension' && part.kind === sideChatAskExtension))
                return yield* new SideChatRefused({
                  message: `${message.id} is the question asked in the side chat`,
                  hint: 'Promote an answer, not the question: pick a reply from the side chat.',
                })
              const answer = SideChatText.textOf(message).trim()
              if (answer === '')
                return yield* new SideChatRefused({
                  message: `${message.id} has no text to promote`,
                  hint: 'Promote an answer with words in it, not a tool call.',
                })
              answers.push(answer)
            }
            const note = yield* kernel
              .invoke(messagesSend, {
                thread: parent.id,
                parts: [
                  { _tag: 'Text', text: SideChatText.promotedNote({ sideChatThreadId: record.sideThread, answers }) },
                  { _tag: 'Extension', kind: sideChatNoteExtension, data: { sideChatThreadId: record.sideThread, messageIds } },
                ],
              })
              .pipe(
                Effect.catchTag('ThreadArchived', () =>
                  Effect.fail(new SideChatRefused({ message: `${parent.id} is archived`, hint: 'Unarchive the thread, then promote again.' })),
                ),
                Effect.catchTag('ThreadNotFound', () =>
                  Effect.fail(new SideChatRefused({ message: `no thread ${parent.id}`, hint: 'Open the thread first; `notre threads list` prints the ids.' })),
                ),
                Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
                Effect.catchTag('MessageAttachmentFailed', error => Effect.fail(new SideChatFailure({ message: error.message, hint: error.hint }))),
              )

            const sideChat: SideChat = {
              threadId: record.sideThread,
              parentThreadId: parent.id,
              title: sideChatTitle(parent.title),
              created: false,
              parentSeq: record.parentSeq,
            }
            return { threadId: parent.id, sideChat, note }
          }),
      })

      /**
       * A purge deletes the threads it names, and the stored link with either side of it goes stale: a purged child
       * leaves a parent pointing at nothing, and a purged parent leaves a side chat nobody reads. Both directions are
       * cleared here, from the ids the purge reports; a purge that skipped everything clears nothing. A failure to
       * clear leaves the link for the open-time not-found path to retire on the next open.
       */
      const forgetPurged = contribute(threadsPurge).finalize({
        name: 'side-chat',
        map: output =>
          output.purged.length === 0
            ? Effect.succeed(output)
            : store.forget(output.purged).pipe(
                Effect.catch(error => Effect.logWarning(`side chat: the purge's links stay until their next open is retired (${error.message})`)),
                Effect.as(output),
              ),
      })

      const exposures = exposeTools({
        name: 'side-chat',
        entries: [
          {
            _tag: 'Tool',
            operation: threadsSideOpen.id,
            cli: { capabilities: [], positional: [{ field: 'thread', env: 'NOTRE_THREAD_ID' }] },
            render: {
              _tag: 'Text',
              lines: [
                'side chat {sideChat.threadId} of {sideChat.parentThreadId}	{sideChat.title}[[ (new)]]',
                { each: 'messages', lines: ['[{seq}] {author.id}	{parts|count} part(s)'] },
              ],
            },
          },
          {
            _tag: 'Tool',
            operation: threadsSideAsk.id,
            cli: { capabilities: ['models'], positional: [{ field: 'thread', env: 'NOTRE_THREAD_ID' }, 'text'] },
            render: { _tag: 'Text', lines: ['asked in {sideChat.threadId}	run {runId}	{state}'] },
          },
          {
            _tag: 'Tool',
            operation: threadsSidePromote.id,
            cli: { capabilities: [], positional: [{ field: 'thread', env: 'NOTRE_THREAD_ID' }] },
            render: { _tag: 'Text', lines: ['promoted into {threadId}	note {note.seq}'] },
          },
        ],
      })

      // The side chat panel, and DSH's `/btw` that opens it: a side question about this thread, which stays untouched.
      const command = contributeUi({
        plugin: 'side-chat',
        entries: [
          sideChatPanel,
          {
            _tag: 'ComposerCommand',
            plugin: 'side-chat',
            id: 'side-chat.btw',
            slash: 'btw',
            title: 'Ask a side question',
            description: 'About this thread, which stays untouched',
            icon: 'chat',
            section: 'thread',
            run: { _tag: 'Page', command: 'page.panel.open', input: { kind: 'side-chat' } },
            needsThread: true,
            more: true,
          },
        ],
      })
      return [open, ask, promote, forgetPurged, whenLoaded(exposures), command]
    }),
  })
