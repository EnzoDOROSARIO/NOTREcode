import { Caller, defineCliCommand, Output, render } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { memoryNote, NoteKind, NoteScope } from '../contracts.ts'

/** `mao memory note`: the flags keep the defaults the command always had (project scope, project kind, no tags). */
export const note = defineCliCommand({
  args: Schema.Struct({ text: Schema.String.annotate({ description: 'The note; credential shapes are redacted before storage.' }) }),
  flags: Schema.Struct({
    scope: Schema.optionalKey(NoteScope.annotate({ description: 'personal | project | team (default project).' })),
    kind: Schema.optionalKey(NoteKind.annotate({ description: 'user | feedback | project | reference (default project).' })),
    tags: Schema.optionalKey(Schema.String.annotate({ description: 'Comma-separated tags.' })),
  }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const tags = (flags.tags ?? '')
        .split(',')
        .map(tag => tag.trim())
        .filter(tag => tag.length > 0)
      const note = yield* caller.invoke(memoryNote, {
        scope: flags.scope ?? 'project',
        kind: flags.kind ?? 'project',
        text: args.text,
        ...(tags.length === 0 ? {} : { tags }),
      })
      const redacted = note.redactions === 0 ? '' : ` (redacted ${note.redactions})`
      yield* render(note, out.line(`n:${note.id} [${note.kind}, ${note.scope}] ${note.text}${redacted}`))
    }),
})
