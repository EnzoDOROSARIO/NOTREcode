import { memoryNote, type NoteKind, type NoteScope } from '@maocode/memory/contracts'
import { Effect } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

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

const note = (target: RemoteTarget, options: MemoryNoteOptions) =>
  withCaller(target, { capabilities: ['memory'] }, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const note = yield* caller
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
  )

/** The memory commands, grouped so the module has one export. */
export const memory = { note }
