import { capabilitiesList } from '@maocode/federation/contracts'
import { runtimeInfo } from '@maocode/runtime'
import { messagesList, ThreadExport, threadsCreate, threadsGet, threadsImport } from '@maocode/threads/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { federationHome, federationOff } from '../federation-hint.ts'
import { formats } from '../format.ts'
import { messageText } from '../message-text.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { projectPath } from '../project.ts'
import { readInput } from '../stdin.ts'

export interface ThreadsListOptions {
  readonly limit: number | undefined
  readonly cursor: string | undefined
  readonly all: boolean
}

/** Thread commands need no capability: the core profile, plus plugin files when the installation has any. */
const core = { capabilities: [] } as const

const create = (target: RemoteTarget, title: string, project: string | undefined) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const path = yield* Path.Path
      // A remote call must not record the caller's directory as the server's project: the server's own project is the
      // default, and an explicit --project names a path on the server, checked there when the thread is recorded.
      const chosen =
        project !== undefined
          ? target._tag === 'Remote'
            ? path.isAbsolute(project)
              ? project
              : yield* cliErrors.failure(
                  `--project ${project} is not an absolute path`,
                  'Pass the absolute path of a directory on the server (the server checks it when it records the thread), or omit --project for the server’s own project.',
                  'invalid_value',
                )
            : path.resolve(project)
          : target._tag === 'Remote'
            ? ((yield* caller.invoke(runtimeInfo, {})).project ?? undefined)
            : yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
      const input = chosen === undefined ? { title } : { title, project: chosen }
      const thread = yield* caller.invoke(threadsCreate, input)
      // A remote thread's project is the server's own when --project is omitted: the caller's directory means nothing
      // there. Say which one it used, so nobody files days of work under a worktree the server happened to sit in.
      const defaulted = target._tag === 'Remote' && project === undefined
      yield* render(
        thread,
        Effect.gen(function* () {
          yield* out.line(thread.id)
          yield* out.line(thread.title)
          if (defaulted)
            yield* out.status(
              `project ${thread.project ?? '(none)'} (the server's own project: pass --project with a directory on that server to file it elsewhere)`,
            )
        }),
      )
    }),
  )

/**
 * `federation.enabled` decides whether this installation holds remote threads at all: read from the installation file
 * without booting a runtime, the way `cli.defaultInterface` is read, so the refusal costs no profile.
 */
const federationEnabled = Effect.map(federationHome, found => found.enabled)

const show = (target: RemoteTarget, thread: string) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const found = yield* caller.invoke(threadsGet, { thread })
      const page = yield* caller.invoke(messagesList, { thread: found.id, limit: 50 })
      yield* render(
        { thread: found, messages: page.messages, next: page.next },
        Effect.gen(function* () {
          yield* out.line(`${found.id}\t${found.title}`)
          yield* out.line(`created ${formats.isoTime(found.createdAt)} · updated ${formats.isoTime(found.updatedAt)} · project ${found.project ?? '(none)'}`)
          if (page.messages.length === 0) return yield* out.line('no messages yet.')
          const names = yield* messageText.authorNames(caller, page.messages)
          for (const message of page.messages) yield* out.line(messageText.line(message, names))
          if (page.next !== null) yield* out.line(`(${page.messages.length} shown; more messages follow)`)
        }),
      )
    }),
  )

/** Capabilities other installations granted a participant whose key lives here, with the current host. */
const remoteList = (target: RemoteTarget) =>
  Effect.gen(function* () {
    const out = yield* Output
    const enabled = yield* federationEnabled
    if (!enabled) {
      const { home } = yield* federationHome
      return yield* federationOff(home)
    }
    yield* withCaller(target, core, caller =>
      Effect.gen(function* () {
        const held = yield* caller.invoke(capabilitiesList, {})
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
    )
  }).pipe(Effect.asVoid)

/**
 * Reads an export document from a file or stdin (`-`) and lets the contract decode it; the import is always a new thread.
 * The file (or the pipe) is this machine's; its CONTENT is what the call sends, so `--remote` imports on the server.
 */
const importThread = (target: RemoteTarget, source: string) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const fs = yield* FileSystem.FileSystem
      const text =
        source === '-'
          ? yield* readInput('-')
          : yield* fs
              .readFileString(source)
              .pipe(
                Effect.mapError(() => cliErrors.failure(`${source} cannot be read`, 'Pass the file `mao threads export` wrote, or - for stdin.', 'not_found')),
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
      const input: typeof threadsImport.input.Type = { document, asNew: true }
      const thread = yield* caller.invoke(threadsImport, input)
      yield* render(
        thread,
        Effect.gen(function* () {
          yield* out.line(thread.id)
          yield* out.line(thread.title)
        }),
      )
    }),
  )

/** The thread commands, grouped so the module has one export. */
export const threads = { create, show, import: importThread, remoteList }
