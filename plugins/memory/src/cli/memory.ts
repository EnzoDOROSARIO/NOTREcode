import { Caller, defineCliCommand, Output, render } from '@notrecode/cli-plugin'
import { Effect, Schema } from 'effect'
import { memoryNote, AnyNoteScope, NoteKind } from '../contracts.ts'

/** `notre memory note`: the flags keep the defaults the command always had (project scope, project kind, no tags). */
export const note = defineCliCommand({
  args: Schema.Struct({ text: Schema.String.annotate({ description: 'The note; credential shapes are redacted before storage.' }) }),
  flags: Schema.Struct({
    scope: Schema.optionalKey(AnyNoteScope.annotate({ description: 'personal | project | team | role:<preset id> (default project).' })),
    kind: Schema.optionalKey(NoteKind.annotate({ description: 'user | feedback | project | reference (default project).' })),
    tags: Schema.optionalKey(Schema.String.annotate({ description: 'Comma-separated tags.' })),
    replaces: Schema.optionalKey(Schema.String.annotate({ description: 'Comma-separated ids of notes this one corrects.' })),
  }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const tags = (flags.tags ?? '')
        .split(',')
        .map(tag => tag.trim())
        .filter(tag => tag.length > 0)
      const replaces = (flags.replaces ?? '')
        .split(',')
        .map(id => id.trim())
        .filter(id => id.length > 0)
      const input = { scope: flags.scope ?? 'project', kind: flags.kind ?? 'project', text: args.text }
      // No tags means the key is absent, not an empty list the row would store as if the user had written `--tags ''`.
      const withTags = tags.length === 0 ? input : { ...input, tags }
      const note = yield* caller.invoke(memoryNote, replaces.length === 0 ? withTags : { ...withTags, replaces })
      const redacted = note.redactions === 0 ? '' : ` (redacted ${note.redactions})`
      const saved = out.line(`n:${note.id} [${note.kind}, ${note.scope}] ${note.text}${redacted}`)
      // The second line names what left the digest and the default search, so the reader sees what moved.
      yield* render(note, replaces.length === 0 ? saved : Effect.andThen(saved, out.line(`replaces ${replaces.map(id => `n:${id}`).join(', ')}`)))
    }),
})
