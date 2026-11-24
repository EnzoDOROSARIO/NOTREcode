import { type SessionSource, sessionsEnable, sessionsImport, sessionsIndex, sessionsSearch, sessionsShow, sessionsSources } from '@maocode/sessions/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const capabilities = ['sessions'] as const

const sources = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel.invoke(sessionsSources, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.forEach(
            result.sources,
            source =>
              Effect.gen(function* () {
                yield* out.line(
                  `${source.source}\t${source.enabled ? 'enabled' : 'disabled'}\t${source.sessions} sessions\t${source.lastIndexedAt === null ? 'never indexed' : formats.isoTime(source.lastIndexedAt)}`,
                )
                for (const root of source.roots) yield* out.line(`\t${root}`)
                yield* out.status(`  ${source.hint}`)
              }),
            { discard: true },
          ),
        )
      }),
    { capabilities },
  )

const enable = (options: { readonly source: SessionSource; readonly enabled: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const status = yield* kernel.invoke(sessionsEnable, options).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          status,
          out.line(`${status.source}\t${status.enabled ? 'enabled' : 'disabled'}${status.enabled ? '' : ' (its sessions were dropped from the index)'}`),
        )
        yield* out.status(status.hint)
      }),
    { capabilities },
  )

const index = (options: { readonly source: SessionSource | undefined; readonly rebuild: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const report = yield* kernel
          .invoke(sessionsIndex, { ...(options.source === undefined ? {} : { source: options.source }), ...(options.rebuild ? { rebuild: true } : {}) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          report,
          Effect.gen(function* () {
            yield* out.line(
              `scanned ${report.scanned} · indexed ${report.indexed} · unchanged ${report.unchanged} · removed ${report.removed} · unsupported ${report.unsupported} · failed ${report.failed.length}`,
            )
            for (const failure of report.failed) yield* out.status(`failed ${failure.path}: ${failure.reason}`)
            if (report.unsupported > 0) yield* out.status('compressed Codex rollouts (.jsonl.zst) are not read; decompress them to index them.')
          }),
        )
      }),
    { capabilities },
  )

const search = (options: { readonly query: string; readonly source: SessionSource | undefined; readonly limit: number | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel
          .invoke(sessionsSearch, {
            query: options.query,
            ...(options.source === undefined ? {} : { source: options.source }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            if (result.hits.length === 0) yield* out.line('no sessions matched. `mao sessions sources` shows what is indexed.')
            for (const hit of result.hits) {
              yield* out.line(`${hit.session.id}\t${formats.isoTime(hit.session.updatedAt)}\t${hit.session.title}`)
              yield* out.line(`\t${hit.snippet}`)
            }
            if (result.indexing) yield* out.status('an index pass is still running; results may grow.')
          }),
        )
      }),
    { capabilities },
  )

const show = (options: { readonly id: string; readonly offset: number | undefined; readonly limit: number | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel
          .invoke(sessionsShow, {
            id: options.id,
            ...(options.offset === undefined ? {} : { offset: options.offset }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            const session = result.session
            yield* out.line(`${session.title}`)
            yield* out.line(`${session.id} · ${session.messages} messages · ${session.cwd ?? '(no directory)'} · ${session.path ?? 'maocode thread'}`)
            for (const message of result.messages)
              yield* out.line(`\n[${message.seq}] ${message.role}${message.at === null ? '' : ` · ${formats.isoTime(message.at)}`}\n${message.text}`)
            if (result.next !== null) yield* out.status(`more: \`mao sessions show ${session.id} --offset ${result.next}\``)
          }),
        )
      }),
    { capabilities },
  )

const importSession = (options: { readonly id: string }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const thread = yield* kernel.invoke(sessionsImport, { id: options.id }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(thread, out.line(`imported ${options.id} as thread ${thread.id}: ${thread.title}`))
        yield* out.status(`continue it with \`mao repl --resume ${thread.id}\``)
      }),
    { capabilities },
  )

/** The session archive commands, grouped so the module has one export. */
export const sessionsCommands = { sources, enable, index, search, show, import: importSession }
