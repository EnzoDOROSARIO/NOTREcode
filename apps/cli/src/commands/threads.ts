import { messagesList, threadsCreate, threadsGet, threadsList } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const list = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const threads = yield* kernel.invoke(threadsList, {}).pipe(Effect.mapError(cliErrors.renderError))
        if (threads.length === 0) return yield* out.line('no threads yet; create one with `mao threads new "<title>"`.')
        for (const thread of threads) yield* out.line(`${thread.id}\t${formats.isoTime(thread.updatedAt)}\t${thread.title}`)
      }),
    { capabilities: [] },
  )

const create = (title: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const thread = yield* kernel.invoke(threadsCreate, { title }).pipe(Effect.mapError(cliErrors.renderError))
        yield* out.line(thread.id)
        yield* out.line(thread.title)
      }),
    { capabilities: [] },
  )

const show = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const found = yield* kernel.invoke(threadsGet, { thread }).pipe(Effect.mapError(cliErrors.renderError))
        yield* out.line(`${found.id}\t${found.title}`)
        yield* out.line(`created ${formats.isoTime(found.createdAt)} · updated ${formats.isoTime(found.updatedAt)} · project ${found.project ?? '(none)'}`)
        const page = yield* kernel.invoke(messagesList, { thread, limit: 50 }).pipe(Effect.mapError(cliErrors.renderError))
        if (page.messages.length === 0) return yield* out.line('no messages yet.')
        for (const message of page.messages) {
          const text = message.parts
            .map(part => {
              switch (part._tag) {
                case 'Text':
                  return part.text
                case 'ToolCall':
                  return `[tool ${part.tool}]`
                case 'ToolResult':
                  return `[${part.isError ? 'tool error' : 'tool result'} ${part.callId}]`
                case 'AttachmentRef':
                  return `[attachment ${part.name ?? part.uri}]`
                case 'Extension':
                  return `[${part.kind}]`
              }
            })
            .join(' ')
          yield* out.line(`${message.seq}\t${message.author.kind}:${message.author.id}\t${text}`)
        }
        if (page.next !== null) yield* out.line(`(${page.messages.length} shown; more messages follow)`)
      }),
    { capabilities: [] },
  )

/** The thread commands, grouped so the module has one export. */
export const threads = { list, create, show }
