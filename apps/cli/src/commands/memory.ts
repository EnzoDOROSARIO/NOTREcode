import { memoryNote, memorySearch, type NoteKind, type NoteScope } from '@maocode/memory/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

export interface MemoryNoteOptions {
  readonly text: string
  readonly scope: NoteScope
  readonly kind: NoteKind
  readonly tags: ReadonlyArray<string>
}

export interface MemorySearchOptions {
  readonly query: string
  readonly scope: NoteScope | undefined
  readonly limit: number | undefined
}

const note = (options: MemoryNoteOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const note = yield* kernel
          .invoke(memoryNote, {
            scope: options.scope,
            kind: options.kind,
            text: options.text,
            ...(options.tags.length === 0 ? {} : { tags: options.tags }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        const redacted = note.redactions === 0 ? '' : ` (redacted ${note.redactions})`
        yield* render(note, out.line(`n:${note.id} [${note.kind}, ${note.scope}] ${note.text}${redacted}`))
      }),
    { capabilities: ['memory'] },
  )

const search = (options: MemorySearchOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const hits = yield* kernel
          .invoke(memorySearch, {
            query: options.query,
            ...(options.scope === undefined ? {} : { scope: options.scope }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          hits,
          Effect.gen(function* () {
            if (hits.length === 0) return yield* out.line('no notes matched.')
            for (const hit of hits) {
              yield* out.line(`${hit.score.toFixed(3)}\tn:${hit.note.id} [${hit.note.kind}, ${hit.note.scope}] ${hit.note.text}`)
              yield* out.line(
                `\t${formats.isoTime(hit.note.createdAt)} · ${hit.note.project ?? '(no project)'}${hit.note.tags.length === 0 ? '' : ` · ${hit.note.tags.join(', ')}`}`,
              )
            }
          }),
        )
      }),
    { capabilities: ['memory'] },
  )

/** The memory commands, grouped so the module has one export. */
export const memory = { note, search }
