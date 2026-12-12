import { Caller, defineCliCommand, Output, render } from '@notrecode/cli-plugin'
import { messageText } from '@notrecode/threads/cli/message-text'
import { type Message, messagesList, threadsGet } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { runsList } from '../contracts.ts'
import { digestMarkdown, digestThread } from './thread-digest.ts'

/** At most this many pages of 500 messages: a digest stays a bounded read. */
const digestPages = 20

/** Reads the whole thread (bounded) and its newest run, then derives the digest without a model call. */
const digest = (thread: string) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const found = yield* caller.invoke(threadsGet, { thread })
    // `threads.get` resolves the short id a list prints; the pages and the run list take the full id it found.
    const id = found.id
    const readPage = (cursor: number | undefined) =>
      cursor === undefined ? caller.invoke(messagesList, { thread: id, limit: 500 }) : caller.invoke(messagesList, { thread: id, limit: 500, cursor })
    let page = yield* readPage(undefined)
    const collected: Array<Message> = [...page.messages]
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each page's cursor comes from the previous page
    for (let read = 1; page.next !== null && read < digestPages; read++) {
      page = yield* readPage(page.next)
      collected.push(...page.messages)
    }
    const [run] = yield* caller.invoke(runsList, { threadId: id, limit: 1 })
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
  })

/**
 * `notre threads digest` reads a thread's newest run beside its messages, and `@notrecode/runs` is the package that already
 * depends on `@notrecode/threads` (the reverse edge would be a workspace cycle), so this command is declared here.
 */
export const digestThreadCommand = defineCliCommand({
  args: Schema.Struct({ thread: Schema.String.annotate({ description: 'Thread id (default: $NOTRE_THREAD_ID).' }) }),
  flags: Schema.Struct({}),
  env: { thread: 'NOTRE_THREAD_ID' },
  run: ({ args }) => digest(args.thread),
})
