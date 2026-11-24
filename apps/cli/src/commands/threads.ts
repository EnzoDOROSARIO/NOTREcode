import { capabilitiesList } from '@maocode/federation/contracts'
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
    ({ kernel, project }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const thread = yield* kernel.invoke(threadsCreate, { title, project }).pipe(Effect.mapError(cliErrors.renderError))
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

/** Capabilities other installations granted a participant whose key lives here, with the current host. */
const remoteList = () =>
  withCliRuntime(
    ({ kernel, runtime }) =>
      Effect.gen(function* () {
        const out = yield* Output
        if (!runtime.config.federation.enabled)
          return yield* cliErrors.failure(
            'federation is not enabled in this installation',
            'Set "federation": { "enabled": true, "publicUrl": "http://<reachable host>:<port>" } in ~/.maocode/config.json, then run `mao accept` on the invitation another installation shared.',
          )
        const held = yield* kernel.invoke(capabilitiesList, {}).pipe(Effect.mapError(cliErrors.renderError))
        if (held.length === 0)
          return yield* out.line(
            'no remote threads; ask another installation for an invitation and run `mao accept <invitation>`. You need a participant key here: `mao op run identities.ensure \'{"name":"you"}\'`.',
          )
        for (const capability of held)
          yield* out.line(`${capability.resource}\t${capability.host}\t${capability.operations.join(',')}\t${formats.isoTime(capability.expiresAt)}`)
      }),
    { capabilities: [] },
  )

/** The thread commands, grouped so the module has one export. */
export const threads = { list, create, show, remoteList }
