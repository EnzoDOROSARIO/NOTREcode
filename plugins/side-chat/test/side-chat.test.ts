import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import type { ModelRequest } from '@notrecode/models/contracts'
import { threadsArchive, threadsList, threadsPurge, threadsTree } from '@notrecode/threads/contracts'
import { Effect, Exit, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { sideChatNoteExtension, threadsSideAsk, threadsSideOpen, threadsSidePromote } from '../src/index.ts'
import { createThread, messagesOf, prompt, say, scratch, session, settled, textOf, transcript } from './harness.ts'

/** Two real SQLite boots with a scripted turn each; the 2 s default is too tight for a cold runtime boot. */
const timeout = 8_000

const userText = (request: ModelRequest) => request.messages.flatMap(message => (message.role === 'user' ? [String(message.content)] : [])).join('\n')

/** The scripted agent answers a side-chat question with the parent fact it was given, and anything else generically. */
const script = (request: ModelRequest) =>
  userText(request).includes('the parser drops the last line') ? { text: ['Read line buffering, not the parser.'] } : { text: ['noted'] }

/**
 * Two questions, two different answers: promoting both shows which one the note lists first. The second turn carries
 * the first question again, so the second question is matched first.
 */
const twoAnswers = (request: ModelRequest) => {
  const text = userText(request)
  if (text.includes('Question: who drops them?')) return { text: ['The writer drops the last line.'] }
  if (text.includes('Question: what reads the lines?')) return { text: ['Line buffering reads the lines.'] }
  return { text: ['noted'] }
}

const sideOf = (kernel: KernelShape, thread: string) => kernel.invoke(threadsSideOpen, { thread })

/** The stored link rows naming `thread` on either side, read straight from the installation's table. */
const storedLinks = (thread: string) =>
  Effect.flatMap(SqlClient.SqlClient, sql =>
    Effect.map(sql<{ readonly side_thread: string }>`SELECT side_thread FROM side_chats WHERE parent_thread = ${thread} OR side_thread = ${thread}`, rows =>
      rows.map(row => row.side_thread),
    ),
  )

describe('side chat', () => {
  it.live(
    'an agent opens one about its own thread; about another thread it is refused and no thread is left behind',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const own = yield* createThread(kernel, 'The agent works here')
            const other = yield* createThread(kernel, 'Somebody else works here')
            const byAgent = (thread: string) =>
              sideOf(kernel, thread).pipe(
                withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread: own.id }, correlationId: 'side-chat-by-agent' }),
              )
            assert.isTrue((yield* byAgent(own.id)).sideChat.created)
            const before = (yield* kernel.invoke(threadsList, {})).threads.length
            const refused = yield* Effect.flip(byAgent(other.id))
            if (refused._tag !== 'SideChatRefused') return assert.fail(`expected a refusal, got ${refused._tag}`)
            assert.include(refused.hint, `agents.send with to: "thread:${other.id}"`)
            assert.strictEqual((yield* kernel.invoke(threadsList, {})).threads.length, before)
          }),
        )
      }),
    timeout,
  )

  it.live(
    'open makes one child thread per parent, records it under that thread, and never writes the parent transcript',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            yield* say(kernel, parent.id, 'the parser drops the last line')
            const before = yield* messagesOf(kernel, parent.id)

            const first = yield* sideOf(kernel, parent.id)
            assert.isTrue(first.sideChat.created, 'the first open makes the side chat')
            assert.notStrictEqual(first.sideChat.threadId, parent.id, 'the side chat is its own thread')
            assert.strictEqual(first.sideChat.parentThreadId, parent.id)
            assert.lengthOf(first.messages, 0, 'a fresh side chat has no messages')

            const second = yield* sideOf(kernel, parent.id)
            assert.isFalse(second.sideChat.created, 'opening again reuses it')
            assert.strictEqual(second.sideChat.threadId, first.sideChat.threadId, 'one side chat per parent')

            const after = yield* messagesOf(kernel, parent.id)
            assert.lengthOf(after, before.length, 'opening a side chat posts nothing into the parent')
            assert.notInclude(transcript(after), 'side chat about', 'no side-chat context leaked into the parent')

            const tree = yield* kernel.invoke(threadsTree, { threadId: first.sideChat.threadId, limit: 40 })
            const node = tree.nodes.find(candidate => candidate.thread.id === first.sideChat.threadId)
            assert.strictEqual(node?.parent?.threadId, parent.id, 'the tree records the side chat under its thread')
            assert.strictEqual(node?.parent?.kind, 'side-chat')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'a question with no model to answer on is refused with the way to pick one, never answered on a default',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script, unrouted: true },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'No model picked')
            const refused = yield* Effect.flip(kernel.invoke(threadsSideAsk, { thread: parent.id, text: 'where should I look?', wait: true }))
            assert.strictEqual(refused._tag, 'SideChatRefused')
            assert.include(refused.hint, 'model picker')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'a purged side chat is opened again with a fresh link instead of the dead one it left behind',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            const first = yield* sideOf(kernel, parent.id)
            yield* kernel.invoke(threadsArchive, { thread: first.sideChat.threadId })
            const purged = yield* kernel.invoke(threadsPurge, { threads: [first.sideChat.threadId], confirm: true })
            assert.deepStrictEqual(purged.purged, [first.sideChat.threadId], 'the side chat was purged for real')

            const reopened = yield* sideOf(kernel, parent.id)
            assert.isTrue(reopened.sideChat.created, 'a purged side chat is opened again, not reused')
            assert.notStrictEqual(reopened.sideChat.threadId, first.sideChat.threadId, 'the reopened side chat is a new thread')
            assert.lengthOf(reopened.messages, 0, 'the reopened side chat starts empty')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'a purge clears the stored link itself, before any open could repair it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            const first = yield* sideOf(kernel, parent.id)
            assert.deepStrictEqual(yield* storedLinks(parent.id), [first.sideChat.threadId], 'the open stored one link')
            yield* kernel.invoke(threadsArchive, { thread: first.sideChat.threadId })
            yield* kernel.invoke(threadsPurge, { threads: [first.sideChat.threadId], confirm: true })
            // No open in between: only the purge's own finalize can have removed the row.
            assert.deepStrictEqual(yield* storedLinks(parent.id), [], 'the purge retired the link it made stale')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'an open retires a stored link whose child no longer exists, however the link was left behind',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const sql = yield* SqlClient.SqlClient
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            // A link no purge went through: its child thread never existed in this installation.
            const dangling = 'thread-that-is-gone'
            yield* sql`INSERT INTO side_chats (parent_thread, side_thread, created_at, parent_seq) VALUES (${parent.id}, ${dangling}, 0, 0)`

            const reopened = yield* sideOf(kernel, parent.id)
            assert.isTrue(reopened.sideChat.created, 'the dead link is not reused')
            assert.notStrictEqual(reopened.sideChat.threadId, dangling)
            assert.deepStrictEqual(yield* storedLinks(parent.id), [reopened.sideChat.threadId], 'the fresh link replaced the dead one')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'archiving a side chat keeps its link, and a purge that skipped it clears nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            const first = yield* sideOf(kernel, parent.id)

            // Purging a live thread is a skip, not a purge: the link has nothing to retire.
            const skipped = yield* kernel.invoke(threadsPurge, { threads: [first.sideChat.threadId], confirm: true })
            assert.lengthOf(skipped.purged, 0, 'a live thread is not purged')
            assert.deepStrictEqual(
              skipped.skipped.map(entry => entry.reason),
              ['not-archived'],
              'the purge reports the refusal as a skip',
            )
            const kept = yield* sideOf(kernel, parent.id)
            assert.isFalse(kept.sideChat.created, 'a skipped purge leaves the link')
            assert.strictEqual(kept.sideChat.threadId, first.sideChat.threadId, 'the same side chat comes back')

            // An archived child is still a thread: archive alone must not lose the link either.
            yield* kernel.invoke(threadsArchive, { thread: first.sideChat.threadId })
            const archived = yield* sideOf(kernel, parent.id)
            assert.isFalse(archived.sideChat.created, 'archiving the side chat keeps its link')
            assert.strictEqual(archived.sideChat.threadId, first.sideChat.threadId, 'the archived side chat is reused')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'reopening after a purge makes the fresh link once, and the next open reuses it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            const first = yield* sideOf(kernel, parent.id)
            yield* kernel.invoke(threadsArchive, { thread: first.sideChat.threadId })
            yield* kernel.invoke(threadsPurge, { threads: [first.sideChat.threadId], confirm: true })

            const reopened = yield* sideOf(kernel, parent.id)
            assert.isTrue(reopened.sideChat.created, 'the first open after the purge makes the side chat')
            const again = yield* sideOf(kernel, parent.id)
            assert.isFalse(again.sideChat.created, 'the next open reuses the fresh link')
            assert.strictEqual(again.sideChat.threadId, reopened.sideChat.threadId, 'one side chat per parent again')
            assert.notStrictEqual(again.sideChat.threadId, first.sideChat.threadId, 'the dead thread is not reused')

            // The fresh side chat is a real thread: it takes messages, and its own purge reopens it once more.
            yield* say(kernel, reopened.sideChat.threadId, 'a note in the fresh side chat')
            const carried = yield* sideOf(kernel, parent.id)
            assert.include(transcript(carried.messages), 'a note in the fresh side chat', 'the fresh side chat reads back its messages')
            yield* kernel.invoke(threadsArchive, { thread: reopened.sideChat.threadId })
            const secondPurge = yield* kernel.invoke(threadsPurge, { threads: [reopened.sideChat.threadId], confirm: true })
            assert.deepStrictEqual(secondPurge.purged, [reopened.sideChat.threadId], 'the fresh link is purged in turn')
            const third = yield* sideOf(kernel, parent.id)
            assert.isTrue(third.sideChat.created, 'a second purge reopens once more')
            assert.notStrictEqual(third.sideChat.threadId, reopened.sideChat.threadId, 'each purge leaves a fresh thread')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'ask carries the parent transcript into the side thread only, and the answer lands there',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            yield* say(kernel, parent.id, 'the parser drops the last line')
            const before = yield* messagesOf(kernel, parent.id)

            const asked = yield* kernel.invoke(threadsSideAsk, { thread: parent.id, text: 'where should I look?', wait: true })
            yield* settled(kernel, asked.runId)

            const sideMessages = yield* messagesOf(kernel, asked.sideChat.threadId)
            const sideText = transcript(sideMessages)
            assert.include(sideText, 'the parser drops the last line', 'the side chat read the parent transcript')
            assert.include(sideText, `Question: where should I look?`)
            assert.include(sideText, 'read-only context', 'the context says it is read-only')
            assert.include(sideText, 'Read line buffering, not the parser.', 'the answer lands in the side thread')

            const after = yield* messagesOf(kernel, parent.id)
            assert.lengthOf(after, before.length, 'asking never posts into the parent')
            assert.notInclude(transcript(after), 'Read line buffering', 'the answer stayed in the side chat')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'promote copies the chosen answer into the parent as a visible note, and refuses a message from elsewhere',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            const other = yield* createThread(kernel, 'Unrelated thread')
            yield* prompt(kernel, parent.id, 'the parser drops the last line')
            const asked = yield* kernel.invoke(threadsSideAsk, { thread: parent.id, text: 'where should I look?', wait: true })
            yield* settled(kernel, asked.runId)
            const sideMessages = yield* messagesOf(kernel, asked.sideChat.threadId)
            const answer = sideMessages.find(message => message.author.kind === 'agent' && textOf(message).includes('Read line buffering'))
            assert.isDefined(answer, 'the side chat answered')

            const before = yield* messagesOf(kernel, parent.id)
            const promoted = yield* kernel.invoke(threadsSidePromote, { thread: parent.id, messageIds: [answer!.id] })
            assert.strictEqual(promoted.threadId, parent.id)

            const after = yield* messagesOf(kernel, parent.id)
            assert.lengthOf(after, before.length + 1, 'the parent gained exactly the note')
            const note = after.at(-1)!
            assert.strictEqual(note.id, promoted.note.id)
            assert.include(textOf(note), 'Read line buffering, not the parser.')
            assert.include(textOf(note), 'From a side chat')
            assert.isTrue(
              note.parts.some(part => part._tag === 'Extension' && part.kind === sideChatNoteExtension),
              'the note carries the side-chat marker',
            )

            const refused = yield* kernel.invoke(threadsSidePromote, { thread: parent.id, messageIds: [before[0]!.id] }).pipe(Effect.flip)
            assert.strictEqual(refused._tag, 'SideChatRefused')
            assert.include(refused.hint, 'only that thread’s own side chat')

            const question = sideMessages.find(message => textOf(message).includes('Question: where should I look?'))
            assert.isDefined(question, 'the side chat holds the question it asked with')
            const notTheQuestion = yield* kernel.invoke(threadsSidePromote, { thread: parent.id, messageIds: [question!.id] }).pipe(Effect.flip)
            assert.strictEqual(notTheQuestion._tag, 'SideChatRefused')
            assert.include(notTheQuestion.hint, 'Promote an answer, not the question')
            assert.lengthOf(yield* messagesOf(kernel, parent.id), after.length, 'the wrapped transcript never reaches the parent')

            const noSideChat = yield* kernel.invoke(threadsSidePromote, { thread: other.id, messageIds: [answer!.id] }).pipe(Effect.flip)
            assert.strictEqual(noSideChat._tag, 'SideChatRefused')
            assert.include(noSideChat.hint, 'Open the side chat about that thread first')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'promote several answers as one note, all or nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script: twoAnswers },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            yield* say(kernel, parent.id, 'the parser drops the last line')
            const first = yield* kernel.invoke(threadsSideAsk, { thread: parent.id, text: 'what reads the lines?', wait: true })
            yield* settled(kernel, first.runId)
            const second = yield* kernel.invoke(threadsSideAsk, { thread: parent.id, text: 'who drops them?', wait: true })
            yield* settled(kernel, second.runId)

            const sideMessages = yield* messagesOf(kernel, first.sideChat.threadId)
            const firstAnswer = sideMessages.find(message => message.author.kind === 'agent' && textOf(message).includes('Line buffering reads the lines.'))
            const secondAnswer = sideMessages.find(message => message.author.kind === 'agent' && textOf(message).includes('The writer drops the last line.'))
            assert.isDefined(firstAnswer, 'the first question was answered')
            assert.isDefined(secondAnswer, 'the second question was answered')

            const before = yield* messagesOf(kernel, parent.id)
            const promoted = yield* kernel.invoke(threadsSidePromote, {
              thread: parent.id,
              messageIds: [secondAnswer!.id, firstAnswer!.id],
            })
            assert.strictEqual(promoted.threadId, parent.id)

            const after = yield* messagesOf(kernel, parent.id)
            assert.lengthOf(after, before.length + 1, 'the parent gained exactly one note')
            const note = after.at(-1)!
            assert.strictEqual(note.id, promoted.note.id)
            const noteText = textOf(note)
            assert.include(noteText, 'From a side chat')
            assert.include(noteText, '2 answers', 'the note says how many answers it carries')
            assert.include(noteText, 'Line buffering reads the lines.')
            assert.include(noteText, 'The writer drops the last line.')
            assert.isBelow(
              noteText.indexOf('The writer drops the last line.'),
              noteText.indexOf('Line buffering reads the lines.'),
              'the note lists the answers in the order the ids were given',
            )
            const marker = note.parts.find(part => part._tag === 'Extension' && part.kind === sideChatNoteExtension)
            assert.isDefined(marker, 'the note carries the side-chat marker')
            assert.deepStrictEqual(
              marker!._tag === 'Extension' ? marker!.data : undefined,
              { sideChatThreadId: first.sideChat.threadId, messageIds: [secondAnswer!.id, firstAnswer!.id] },
              'the marker lists both ids in that order',
            )

            const question = sideMessages.find(message => textOf(message).includes('Question: who drops them?'))
            assert.isDefined(question, 'the side chat holds the question it asked with')
            const refused = yield* kernel.invoke(threadsSidePromote, { thread: parent.id, messageIds: [secondAnswer!.id, question!.id] }).pipe(Effect.flip)
            assert.strictEqual(refused._tag, 'SideChatRefused')
            assert.include(refused.message, question!.id, 'the refusal names the offending id')
            assert.lengthOf(yield* messagesOf(kernel, parent.id), after.length, 'one refused id promotes nothing')

            const empty = Schema.decodeExit(threadsSidePromote.input)({ thread: parent.id, messageIds: [] })
            assert.isTrue(Exit.isFailure(empty), 'an empty list fails decoding')
          }),
        )
      }),
    timeout,
  )

  it.live(
    'open shows and promote copies an answer past the first page of a long side chat',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* createThread(kernel, 'Parser drops the last line')
            yield* say(kernel, parent.id, 'the parser drops the last line')
            const opened = yield* sideOf(kernel, parent.id)
            // A page of a side chat is 200 messages; this one runs two past it, so the newest answer is off the first page.
            for (let index = 0; index < 199; index += 1) yield* say(kernel, opened.sideChat.threadId, `earlier note ${index}`)
            const asked = yield* kernel.invoke(threadsSideAsk, { thread: parent.id, text: 'where should I look?', wait: true })
            yield* settled(kernel, asked.runId)

            const all = yield* messagesOf(kernel, asked.sideChat.threadId)
            assert.lengthOf(all, 201, 'the side chat holds 201 messages')
            const answer = all.at(-1)!
            assert.include(textOf(answer), 'Read line buffering, not the parser.', 'the newest answer is the 201st message')

            const reopened = yield* sideOf(kernel, parent.id)
            assert.include(
              transcript(reopened.messages),
              'Read line buffering, not the parser.',
              'open returns the newest page, so it shows the answer that came past 200',
            )

            const promoted = yield* kernel.invoke(threadsSidePromote, { thread: parent.id, messageIds: [answer.id] })
            assert.strictEqual(promoted.note.id, (yield* messagesOf(kernel, parent.id)).at(-1)!.id)
            assert.include(textOf(promoted.note), 'Read line buffering, not the parser.', 'promote finds the answer past the first page')
          }),
        )
      }),
    // 200 messages are written before the turn runs; the harness's 8 s covers a boot, not 200 writes.
    20_000,
  )
})
