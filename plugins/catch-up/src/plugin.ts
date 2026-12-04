import { contribute, CurrentInvocation, definePlugin, Kernel, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { contributeUi } from '@maocode/runtime-contracts/ui'
import { messagesList } from '@maocode/threads/contracts'
import { threadsSeen } from '@maocode/threads/seen'
import { Effect, Schema } from 'effect'
import { CatchUpUnavailable, catchUpRecap, operations } from './contracts.ts'
import { foldRecap, TurnRow } from './fold.ts'
import { catchUpBar } from './ui-metadata.ts'

const decodeTurns = Schema.decodeUnknownEffect(Schema.Struct({ turns: Schema.Array(TurnRow) }))

/** A recap reads at most this many new messages: a thread left for days still answers in one read. */
const messageBudget = 500

const unavailable = (error: { readonly _tag: string; readonly message?: string }) =>
  new CatchUpUnavailable({
    message: `the thread could not be read: ${error.message === undefined || error.message === '' ? error._tag : error.message}`,
    hint: 'Check the thread id with `mao threads list`, and that the threads plugin is on (`mao plugins list`).',
  })

const exposures = exposeTools({
  name: 'catch-up',
  entries: [
    {
      _tag: 'Tool',
      operation: catchUpRecap.id,
      cli: { positional: ['threadId'] },
      render: {
        _tag: 'Text',
        lines: ['since seq {after}: {turns} turns · {toolCalls} tool calls · {changedFiles.length} files · {status}', '[[{lastAnswer}]]'],
      },
    },
  ],
})

/**
 * Catch-up (Discord's new-messages line, Zulip's "where you land", Slack Catch Up): a thread opens at the first message
 * after the reader's place, and a quiet row says what happened since, counted from the messages, no model. The place
 * itself is the threads plugin's (`threads.seen`); this plugin adds the recap and the timeline bar. Off by default.
 */
export const catchUpPlugin = () =>
  definePlugin({
    id: 'catch-up',
    version: '0.1.0',
    operations,
    setup: Effect.succeed([
      contribute(catchUpRecap).impl({
        name: 'messages',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const invocation = yield* CurrentInvocation
            const after = input.after ?? (yield* kernel.invoke(threadsSeen, { thread: input.threadId })).seq
            const page = yield* kernel.invoke(messagesList, { thread: input.threadId, cursor: after, order: 'asc', limit: messageBudget })
            // The agent loop is an optional peer: without it the recap still counts turns and calls, with no status or files.
            const turns = yield* kernel.invokeEncoded('turns.summary', { threadId: input.threadId, limit: 50 }).pipe(
              Effect.flatMap(decodeTurns),
              Effect.map(answer => answer.turns),
              Effect.orElseSucceed(() => []),
            )
            return foldRecap({ threadId: input.threadId, after, me: invocation.participant.id, messages: page.messages, turns })
          }).pipe(Effect.mapError(unavailable), Effect.withSpan('catch-up recap', { attributes: { threadId: input.threadId } })),
      }),
      whenLoaded(exposures),
      contributeUi({ plugin: 'catch-up', entries: [catchUpBar] }),
    ]),
  })
