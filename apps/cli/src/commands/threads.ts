import { capabilitiesList } from '@maocode/federation/contracts'
import { messagesList, ThreadExport, threadsCreate, threadsGet, threadsImport } from '@maocode/threads/contracts'
import { Effect, FileSystem, Schema } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { messageText } from '../message-text.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { readInput } from '../stdin.ts'

export interface ThreadsListOptions {
  readonly limit: number | undefined
  readonly cursor: string | undefined
  readonly all: boolean
}

/** Thread commands need no capability: the core profile, plus plugin files when the installation has any. */
const core = { capabilities: [] } as const

const create = (title: string) =>
  withCliRuntime(
    ({ kernel, project }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const thread = yield* kernel.invoke(threadsCreate, { title, project }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          thread,
          Effect.gen(function* () {
            yield* out.line(thread.id)
            yield* out.line(thread.title)
          }),
        )
      }),
    core,
  )

const show = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const found = yield* kernel.invoke(threadsGet, { thread }).pipe(Effect.mapError(cliErrors.renderError))
        const page = yield* kernel.invoke(messagesList, { thread, limit: 50 }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          { thread: found, messages: page.messages, next: page.next },
          Effect.gen(function* () {
            yield* out.line(`${found.id}\t${found.title}`)
            yield* out.line(`created ${formats.isoTime(found.createdAt)} · updated ${formats.isoTime(found.updatedAt)} · project ${found.project ?? '(none)'}`)
            if (page.messages.length === 0) return yield* out.line('no messages yet.')
            for (const message of page.messages) yield* out.line(messageText.line(message))
            if (page.next !== null) yield* out.line(`(${page.messages.length} shown; more messages follow)`)
          }),
        )
      }),
    core,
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
        yield* render(
          held,
          held.length === 0
            ? out.line(
                'no remote threads; ask another installation for an invitation and run `mao accept <invitation>`. You need a participant key here: `mao ops run identities.ensure \'{"name":"you"}\'`.',
              )
            : Effect.forEach(
                held,
                capability =>
                  out.line(`${capability.resource}\t${capability.host}\t${capability.operations.join(',')}\t${formats.isoTime(capability.expiresAt)}`),
                { discard: true },
              ),
        )
      }),
    core,
  )

/** Reads an export document from a file or stdin (`-`) and lets the contract decode it; the import is always a new thread. */
const importThread = (source: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const fs = yield* FileSystem.FileSystem
        const text =
          source === '-'
            ? yield* readInput('-')
            : yield* fs
                .readFileString(source)
                .pipe(
                  Effect.mapError(() =>
                    cliErrors.failure(`${source} cannot be read`, 'Pass the file `mao threads export` wrote, or - for stdin.', 'not_found'),
                  ),
                )
        const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadExport))(text).pipe(
          Effect.mapError(error =>
            cliErrors.failure(
              `${source} is not a thread export: ${error.message}`,
              'Pass the file `mao threads export` wrote (format maocode.threads.export).',
              'invalid_value',
            ),
          ),
        )
        const thread = yield* kernel.invoke(threadsImport, { document, asNew: true }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          thread,
          Effect.gen(function* () {
            yield* out.line(thread.id)
            yield* out.line(thread.title)
          }),
        )
      }),
    core,
  )

/** The thread commands, grouped so the module has one export. */
export const threads = { create, show, import: importThread, remoteList }
