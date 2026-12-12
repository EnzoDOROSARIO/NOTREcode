import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { OperationFormEvents } from '@notrecode/web-plugin/operation-form'
import { Effect } from 'effect'
import { LoadTool, OperationForm, OperationFormMessage } from '../src/web/views/operation-form-component.ts'
import { loadPaletteTools, type PaletteTool } from '../src/web/views/palette-tools.ts'

/**
 * The palette's operation form for a plugin's view (`views/operation-form-component.ts`, the Policies tester): the
 * fields come from the operation's input Schema as the palette's `>` form derives them, and every edit tells the view the
 * input it stands for — a number typed as a word is named, never sent as text.
 */

const shellRun: PaletteTool = {
  operation: 'shell.run',
  kind: 'mutation',
  description: 'Run a shell command.',
  readOnly: false,
  destructive: false,
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The command line.' },
      timeout: { type: 'number', description: 'Seconds before it stops.' },
    },
    required: ['command'],
  },
  outputSchema: { type: 'object' },
}

describe('Operation form', () => {
  it.effect('draws one field per input property and tells its view the input after every edit', () =>
    Effect.gen(function* () {
      yield* loadPaletteTools
      const s = yield* HtmlScene.make(OperationForm, { operation: 'shell.run' })
      s.expectExact(LoadTool.make({ operation: 'shell.run' }))
        .resolve(LoadTool, OperationFormMessage.Loaded({ tool: shellRun }))
        .emitted(OperationFormEvents.Changed({ input: {}, error: '' }))
        .expect(Locator.attr('data-tool-field'))
        .toHaveCount(2)
        .type(Locator.attr('id', 'operation-form-shell-run--command'), 'git push --force')
        .emitted(OperationFormEvents.Changed({ input: { command: 'git push --force' }, error: '' }))
        .type(Locator.attr('id', 'operation-form-shell-run--timeout'), 'soon')
        // While a field cannot be read the view gets why, and holds its call back.
        .emitted(OperationFormEvents.Changed({ input: {}, error: 'Timeout needs a number.' }))
    }),
  )

  it.effect('an operation the installation does not have says so with the command that lists them', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OperationForm, { operation: 'secret.op' })
      s.resolve(LoadTool, OperationFormMessage.Failed({ message: 'secret.op is not an operation of this installation: run `notre ops list` to see them.' }))
        .expect(Locator.attr('role', 'alert'))
        .toHaveText(/notre ops list/)
    }),
  )
})
