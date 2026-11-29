import { Caller, type CallerShape, defineCliCommand, failure, isoTime, Output, projectPath, readInput, render } from '@maocode/cli-plugin'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { messagesList, ModelChanges, ThreadExport, threadsCreate, threadsGet, threadsImport, threadsModel } from '../contracts.ts'
import { messageText } from './message-text.ts'

/**
 * `runtime.info` carries the server's own project, which a remote `threads new` files the thread under: this plugin cannot
 * depend on `@maocode/runtime` (it depends on every built-in), so the call goes by id and this Schema reads the one field
 * it needs.
 */
const RuntimeProject = Schema.Struct({ project: Schema.NullOr(Schema.String) })

const serverProject = (caller: CallerShape) =>
  caller.invokeEncoded('runtime.info', {}).pipe(
    Effect.flatMap(output =>
      Schema.decodeUnknownEffect(RuntimeProject)(output).pipe(
        Effect.mapError(() =>
          failure('runtime.info answered a shape this command does not know', 'Update the CLI so its contracts match the runtime, then retry.'),
        ),
      ),
    ),
    Effect.map(found => found.project ?? undefined),
  )

/**
 * The project a new thread records. A remote call must not record the caller's directory as the server's project: the
 * server's own project is the default, and an explicit --project names a path on the server, checked there when the
 * thread is recorded.
 */
const chosenProject = (options: { readonly caller: CallerShape; readonly path: Path.Path; readonly project: string | undefined }) =>
  Effect.gen(function* () {
    if (options.project === undefined)
      return options.caller.remote
        ? yield* serverProject(options.caller)
        : yield* projectPath.pipe(Effect.mapError(() => failure('this directory cannot be resolved', 'Pass --project with the directory to record.')))
    if (!options.caller.remote) return options.path.resolve(options.project)
    if (options.path.isAbsolute(options.project)) return options.project
    return yield* failure(
      `--project ${options.project} is not an absolute path`,
      'Pass the absolute path of a directory on the server (the server checks it when it records the thread), or omit --project for the server’s own project.',
      'invalid_value',
    )
  })

const create = (title: string, project: string | undefined) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const path = yield* Path.Path
    const chosen = yield* chosenProject({ caller, path, project })
    const thread = yield* caller.invoke(threadsCreate, chosen === undefined ? { title } : { title, project: chosen })
    // A remote thread's project is the server's own when --project is omitted: the caller's directory means nothing
    // there. Say which one it used, so nobody files days of work under a worktree the server happened to sit in.
    const defaulted = caller.remote && project === undefined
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
  })

/**
 * How many messages `threads show` previews. The summary is the end of the thread, so only the latest page is worth
 * reading here; the paging hint below names the command for the rest.
 */
const showMessages = 10

const show = (thread: string) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const found = yield* caller.invoke(threadsGet, { thread })
    // Only `order: desc` answers the newest page; it is printed oldest first, so the preview still reads as a
    // transcript. `next` is the seq to read the earlier page from, unchanged.
    const page = yield* caller.invoke(messagesList, { thread: found.id, limit: showMessages, order: 'desc' })
    const latest = page.messages.toReversed()
    // A server older than `threads.model` still shows the thread, without the model line.
    const model = yield* caller.invoke(threadsModel, { thread: found.id }).pipe(Effect.orElseSucceed(() => null))
    yield* render(
      { thread: found, messages: latest, next: page.next, model },
      Effect.gen(function* () {
        // The id is the one thing a reader copies, so it stays whole and the title gives way.
        yield* out.line(`${found.id}\t${messageText.fitCells(found.title, messageText.narrowColumns - messageText.cellWidth(found.id) - 1)}`)
        yield* out.line(`created ${isoTime(found.createdAt)} · updated ${isoTime(found.updatedAt)} · project ${found.project ?? '(none)'}`)
        const current = model?.current ?? null
        if (model !== null && current !== null) {
          const origin = model.parent === null ? '' : ` · ${model.origin} from ${model.parent.threadId}`
          const changed = model.changes.length > 1 ? ` · ${model.changes.length - 1} change(s): mao threads model ${found.id}` : ''
          yield* out.line(`model ${ModelChanges.label(current)}${origin}${changed}`)
        }
        if (latest.length === 0) return yield* out.line('no messages yet.')
        const names = yield* messageText.authorNames(caller, latest)
        for (const message of latest) yield* out.line(messageText.line(message, names))
        if (page.next !== null)
          yield* out.status(`earlier messages: mao threads messages ${found.id} --limit ${showMessages} --order desc --cursor ${page.next}`)
      }),
    )
  })

/**
 * Reads an export document from a file or stdin (`-`) and lets the contract decode it; the import is always a new thread.
 * The file (or the pipe) is this machine's; its CONTENT is what the call sends, so `--remote` imports on the server.
 */
const importThread = (source: string) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const fs = yield* FileSystem.FileSystem
    const text =
      source === '-'
        ? yield* readInput('-')
        : yield* fs
            .readFileString(source)
            .pipe(Effect.mapError(() => failure(`${source} cannot be read`, 'Pass the file `mao threads export` wrote, or - for stdin.', 'not_found')))
    const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadExport))(text).pipe(
      Effect.mapError(error =>
        failure(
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
  })

const noFields = Schema.Struct({})

export const newThread = defineCliCommand({
  args: Schema.Struct({ title: Schema.String.annotate({ description: 'Thread title.' }) }),
  flags: Schema.Struct({
    project: Schema.optionalKey(
      Schema.String.annotate({
        description: "The project to record: a path on the server for a remote call; default this directory, or the server's own project.",
      }),
    ),
  }),
  run: ({ args, flags }) => create(args.title, flags.project),
})

export const showThread = defineCliCommand({
  args: Schema.Struct({ thread: Schema.String.annotate({ description: 'Thread id (default: $MAO_THREAD_ID).' }) }),
  flags: noFields,
  env: { thread: 'MAO_THREAD_ID' },
  run: ({ args }) => show(args.thread),
})

export const importExport = defineCliCommand({
  args: Schema.Struct({ file: Schema.String.annotate({ description: 'An export document, or - for stdin.' }) }),
  flags: noFields,
  run: ({ args }) => importThread(args.file),
})
