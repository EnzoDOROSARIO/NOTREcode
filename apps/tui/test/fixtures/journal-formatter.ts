import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools, type ToolDescriptor } from '@notrecode/runtime-contracts/exposure'
import { Effect, Schema } from 'effect'

/**
 * The journal fixture `apps/cli/test/generated.test.ts` installs from a plugin directory, as a plugin a test hands to a
 * kernel: `journal.show` answers an entry, and the exposure renders it through `journal.render` with a `Formatter` spec
 * (`plugins/mcp/src/render.ts`). A template cannot say what a person wants to read, so the entry names an operation and
 * the channels call it with `{ operation, input, output }` and print what it answers.
 *
 * Two surfaces read the same fixture: the TUI (`Invoke` → `Invoked.text`) and the web palette (`PaletteTools.run`). The
 * formatter answers two lines, one of them a status line, so a surface that printed the entry JSON instead, or that
 * dropped the status line, is red rather than plausibly green.
 */

const Entry = Schema.Struct({ id: Schema.String, text: Schema.String, words: Schema.Array(Schema.String) })
const Lines = Schema.Struct({ lines: Schema.Array(Schema.Struct({ status: Schema.Boolean, text: Schema.String })) })
const RenderInput = Schema.Struct({ operation: Schema.String, input: Schema.Json, output: Schema.Json })

const entries = [
  { id: 'e1', text: 'a first entry', words: ['a', 'first', 'entry'] },
  { id: 'e2', text: 'a second entry', words: ['a', 'second', 'entry'] },
]

const entryOf = (id: string) => entries.find(entry => entry.id === id) ?? { id, text: 'nothing written', words: [] }

const show = defineOperation({ id: 'journal.show', kind: 'query', description: 'One entry.', input: Schema.Struct({ id: Schema.String }), output: Entry })

const render = defineOperation({
  id: 'journal.render',
  kind: 'query',
  description: 'Renders an entry as one line of text and a status line counting its words.',
  input: RenderInput,
  output: Lines,
})

/** The exposure's render spec: what a channel reads instead of the entry's JSON. */
const journalRenderSpec = { _tag: 'Formatter' as const, operation: render.id }

/** The formatter's answer: one line of text and a status line, so a surface that drops the status line is red. */
const journalFormatter = (input: { readonly operation: string; readonly output: unknown }) =>
  Effect.map(Schema.decodeUnknownEffect(Entry)(input.output).pipe(Effect.orDie), entry => ({
    lines: [
      { status: false, text: `${entry.id}: ${entry.text}` },
      { status: true, text: `${String(entry.words.length)} words in ${input.operation}` },
    ],
  }))

/**
 * The plugin a test adds to a kernel: the two operations, their implementations and the exposure entry. `expose: false`
 * is for a kernel that loads no `mcp` plugin (`tools.exposed` belongs to it): the operations and the descriptor stay
 * real, and the exposure itself is proven where the CLI and TUI run it.
 */
export const journalPlugin = (options: { readonly expose?: boolean } = {}) => {
  return definePlugin({
    id: 'journal',
    version: '1.0.0',
    operations: [show, render],
    setup: Effect.succeed([
      contribute(show).impl({ name: 'journal', run: input => Effect.succeed(entryOf(input.id)) }),
      contribute(render).impl({ name: 'journal', run: journalFormatter }),
      ...(options.expose === false
        ? []
        : [
            exposeTools({
              name: 'journal',
              entries: [
                { _tag: 'Tool', operation: show.id, render: journalRenderSpec },
                { _tag: 'Internal', operation: render.id, reason: 'Renders journal.show where an exposure declares a Formatter.' },
              ],
            }),
          ]),
    ]),
  })
}

/** The tool descriptor a channel holds for `journal.show`: the shape `tools.list` answers with, formatter spec included. */
export const journalTool = (): ToolDescriptor => ({
  operation: show.id,
  kind: 'query',
  description: 'One entry.',
  readOnly: true,
  destructive: false,
  inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
  outputSchema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' }, words: { type: 'array', items: { type: 'string' } } } },
  render: journalRenderSpec,
})
