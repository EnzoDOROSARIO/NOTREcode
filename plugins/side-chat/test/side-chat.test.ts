import { assert, describe, it } from '@effect/vitest'
import { Kernel, type KernelShape } from '@maocode/kernel'
import type { ModelRequest } from '@maocode/models/contracts'
import { threadsTree } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { sideChatNoteExtension, threadsSideAsk, threadsSideOpen, threadsSidePromote } from '../src/index.ts'
import { createThread, messagesOf, prompt, say, scratch, session, settled, textOf, transcript } from './harness.ts'

/** Two real SQLite boots with a scripted turn each; the 2 s default is too tight for a cold runtime boot. */
const timeout = 8_000

const userText = (request: ModelRequest) => request.messages.flatMap(message => (message.role === 'user' ? [String(message.content)] : [])).join('\n')

/** The scripted agent answers a side-chat question with the parent fact it was given, and anything else generically. */
const script = (request: ModelRequest) =>
  userText(request).includes('the parser drops the last line') ? { text: ['Read line buffering, not the parser.'] } : { text: ['noted'] }

const sideOf = (kernel: KernelShape, thread: string) => kernel.invoke(threadsSideOpen, { thread })

describe('side chat', () => {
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
            const promoted = yield* kernel.invoke(threadsSidePromote, { thread: parent.id, messageId: answer!.id })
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

            const refused = yield* kernel.invoke(threadsSidePromote, { thread: parent.id, messageId: before[0]!.id }).pipe(Effect.flip)
            assert.strictEqual(refused._tag, 'SideChatRefused')
            assert.include(refused.hint, 'only that thread’s own side chat')

            const question = sideMessages.find(message => textOf(message).includes('Question: where should I look?'))
            assert.isDefined(question, 'the side chat holds the question it asked with')
            const notTheQuestion = yield* kernel.invoke(threadsSidePromote, { thread: parent.id, messageId: question!.id }).pipe(Effect.flip)
            assert.strictEqual(notTheQuestion._tag, 'SideChatRefused')
            assert.include(notTheQuestion.hint, 'Promote an answer, not the question')
            assert.lengthOf(yield* messagesOf(kernel, parent.id), after.length, 'the wrapped transcript never reaches the parent')

            const noSideChat = yield* kernel.invoke(threadsSidePromote, { thread: other.id, messageId: answer!.id }).pipe(Effect.flip)
            assert.strictEqual(noSideChat._tag, 'SideChatRefused')
            assert.include(noSideChat.hint, 'Open the side chat about that thread first')
          }),
        )
      }),
    timeout,
  )
})
