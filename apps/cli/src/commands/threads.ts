import { capabilitiesList } from '@maocode/federation/contracts'
import {
  messagesList,
  ThreadExport,
  threadsArchive,
  threadsCreate,
  threadsExport,
  threadsFork,
  threadsGet,
  threadsImport,
  threadsList,
  threadsRename,
  threadsSearch,
  threadsUnarchive,
} from '@maocode/threads/contracts'
import { Effect, FileSystem, Schema } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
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

const list = (options: ThreadsListOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const page = yield* kernel
          .invoke(threadsList, {
            ...(options.limit === undefined ? {} : { limit: options.limit }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.all ? { includeArchived: true } : {}),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          page,
          Effect.gen(function* () {
            if (page.threads.length === 0) return yield* out.line('no threads yet; create one with `mao threads new "<title>"`.')
            for (const thread of page.threads) yield* out.line(`${thread.id}\t${formats.isoTime(thread.updatedAt)}\t${thread.title}`)
            if (page.next !== null) yield* out.status(`more threads: mao threads list --cursor ${page.next}`)
          }),
        )
      }),
    core,
  )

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

const search = (options: { readonly query: string; readonly limit: number | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const found = yield* kernel
          .invoke(threadsSearch, { query: options.query, ...(options.limit === undefined ? {} : { limit: options.limit }) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          found,
          found.hits.length === 0
            ? out.line('no thread matched.')
            : Effect.forEach(found.hits, hit => out.line(`${hit.thread.id}\t${hit.thread.title}\t${hit.matches} match(es)\t${hit.snippet}`), { discard: true }),
        )
      }),
    core,
  )

/** The export document is JSON in every mode: it is the artifact (`mao threads export <id> > thread.json`). */
const exportThread = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const document = yield* kernel.invokeEncoded(threadsExport.id, { threadId: thread }).pipe(Effect.mapError(cliErrors.renderWireError))
        yield* out.line(yield* formats.prettyJson(document))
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

const fork = (options: { readonly thread: string; readonly atSeq: number | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const forked = yield* kernel
          .invoke(threadsFork, { threadId: options.thread, ...(options.atSeq === undefined ? {} : { atSeq: options.atSeq }) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          forked,
          Effect.gen(function* () {
            yield* out.line(forked.id)
            yield* out.line(forked.title)
          }),
        )
      }),
    core,
  )

const rename = (options: { readonly thread: string; readonly title: string }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const renamed = yield* kernel.invoke(threadsRename, { thread: options.thread, title: options.title }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(renamed, out.line(`${renamed.id}\t${renamed.title}`))
      }),
    core,
  )

/** Archiving hides a thread and makes it read-only; nothing is deleted, so `unarchive` is the whole reversal. */
const archive = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const archived = yield* kernel.invoke(threadsArchive, { thread }).pipe(Effect.mapError(cliErrors.renderError))
        const since = archived.archivedAt === null ? '' : ` since ${formats.isoTime(archived.archivedAt)}`
        yield* render(archived, out.line(`archived ${archived.id}${since}\t${archived.title}`))
      }),
    core,
  )

const unarchive = (thread: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const restored = yield* kernel.invoke(threadsUnarchive, { thread }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(restored, out.line(`unarchived ${restored.id}\t${restored.title}`))
      }),
    core,
  )

/** The thread commands, grouped so the module has one export. */
export const threads = { list, create, show, search, export: exportThread, import: importThread, fork, remoteList, rename, archive, unarchive }
