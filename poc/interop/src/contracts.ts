import { Effect, Schema, Stream } from 'effect'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'

// The `u` flag is what lets Effect export the regex as a JSON Schema `pattern`.
const Slug = Schema.String.check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)).annotate({ identifier: 'Slug' })

const Note = Schema.Struct({
  id: Schema.String,
  title: Schema.NonEmptyString,
  slug: Slug,
  body: Schema.String,
  words: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  tags: Schema.Array(Schema.String),
}).annotate({ identifier: 'Note' })
type Note = typeof Note.Type

export class NoteRejected extends Schema.TaggedError<NoteRejected>()('NoteRejected', { reason: Schema.String }) {}

export const textSlugify = defineOperation({
  id: 'text.slugify',
  kind: 'query',
  description: 'Turns free text into a URL slug.',
  input: Schema.Struct({ text: Schema.NonEmptyString }),
  output: Schema.Struct({ slug: Slug }),
})

export const notesCreate = defineOperation({
  id: 'notes.create',
  kind: 'mutation',
  description: 'Creates a note. Runs only when the user asked.',
  input: Schema.Struct({ title: Schema.NonEmptyString, body: Schema.String, tags: Schema.optionalKey(Schema.Array(Schema.String)) }),
  output: Note,
  error: NoteRejected,
})

const notesList = defineOperation({
  id: 'notes.list',
  kind: 'query',
  description: 'Lists notes, optionally filtered by tag.',
  input: Schema.Struct({ tag: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Note),
})

const notesWatch = defineOperation({
  id: 'notes.watch',
  kind: 'subscription',
  description: 'Live list of notes.',
  input: Schema.Struct({}),
  output: Schema.Array(Note),
  onGenerationChange: 'restart',
})

export const noteOperations = [textSlugify, notesCreate, notesList, notesWatch]

const slugifyNative = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

/** First-party baseline: owns the contracts and ships native defaults that other plugins (any language) can replace. */
export const notesPlugin = definePlugin({
  id: 'notes',
  version: '1.0.0',
  operations: noteOperations,
  setup: Effect.sync(() => {
    const notes: Array<Note> = []
    return [
      contribute(textSlugify).impl({ name: 'native', strength: 'default', run: input => Effect.succeed({ slug: slugifyNative(input.text) }) }),
      contribute(notesCreate).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const slugged = yield* kernel.invoke(textSlugify, { text: input.title })

            const note: Note = {
              id: `n${notes.length + 1}`,
              title: input.title,
              slug: slugged.slug,
              body: input.body,
              words: input.body.split(/\s+/).filter(Boolean).length,
              tags: input.tags ?? [],
            }
            notes.push(note)
            return note
          }),
      }),
      contribute(notesList).impl({
        name: 'local',
        strength: 'default',
        run: input => Effect.sync(() => notes.filter(note => input.tag === undefined || note.tags.includes(input.tag))),
      }),
      contribute(notesWatch).impl({ name: 'local', strength: 'default', run: () => Stream.make([...notes]) }),
    ]
  }),
})
