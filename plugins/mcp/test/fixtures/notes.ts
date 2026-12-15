import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, PubSub, Schema, Stream } from 'effect'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'

const Note = Schema.Struct({ id: Schema.String, text: Schema.String })

export const notesList = defineOperation({ id: 'notes.list', kind: 'query', description: 'Every note.', input: Schema.Struct({}), output: Schema.Array(Note) })
export const notesAdd = defineOperation({
  id: 'notes.add',
  kind: 'mutation',
  description: 'Add a note. Runs only when the user asked.',
  input: Schema.Struct({ text: Schema.String }),
  output: Note,
})
const notesWatch = defineOperation({ id: 'notes.watch', kind: 'subscription', input: Schema.Struct({}), output: Schema.Array(Note) })
const notesSecret = defineOperation({ id: 'notes.secret', kind: 'query', input: Schema.Struct({}), output: Schema.String })

/** A plugin that marks its operations through the exposure convention; MCP callers must be approved to add notes. */
export const notesPlugin = definePlugin({
  id: 'notes',
  version: '1.0.0',
  operations: [notesList, notesAdd, notesWatch, notesSecret],
  setup: Effect.gen(function* () {
    const notes: Array<typeof Note.Type> = []
    const changes = yield* PubSub.unbounded<void>()

    return [
      contribute(notesList).impl({ name: 'memory', run: () => Effect.sync(() => [...notes]) }),
      contribute(notesAdd).impl({
        name: 'memory',
        run: input =>
          Effect.gen(function* () {
            const note = { id: `n${notes.length + 1}`, text: input.text }
            notes.push(note)
            yield* PubSub.publish(changes, undefined)

            return note
          }),
      }),
      contribute(notesWatch).impl({
        name: 'memory',
        run: () => Stream.concat(Stream.succeed([...notes]), Stream.fromPubSub(changes).pipe(Stream.map(() => [...notes]))),
      }),
      contribute(notesSecret).impl({ name: 'memory', run: () => Effect.succeed('hidden') }),
      contribute(notesAdd).admit({
        name: 'mcp-needs-approval',
        match: { participant: 'mcp' },
        guard: () => Effect.succeed(Verdict.ask('MCP callers need approval to add notes')),
      }),
      exposeTools({
        name: 'notes',
        entries: [
          { _tag: 'Tool', operation: 'notes.list' },
          { _tag: 'Tool', operation: 'notes.add' },
          { _tag: 'Resource', uri: 'notrecode://notes', name: 'notes', read: 'notes.list', watch: 'notes.watch' },
        ],
      }),
    ]
  }),
})

const extraOperation = defineOperation({ id: 'notes.count', kind: 'query', input: Schema.Struct({}), output: Schema.Int })
export const extraPlugin = definePlugin({
  id: 'notes-count',
  version: '1.0.0',
  operations: [extraOperation],
  setup: Effect.succeed([
    contribute(extraOperation).impl({ name: 'zero', run: () => Effect.succeed(0) }),
    exposeTools({ name: 'count', entries: [{ _tag: 'Tool', operation: 'notes.count' }] }),
  ]),
})
