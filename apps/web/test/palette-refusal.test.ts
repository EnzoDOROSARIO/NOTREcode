// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { OperationDenied, ResolutionError } from '@maocode/kernel'
import { Effect } from 'effect'
import type { HtmlBuilder } from 'foldkit/html'
import { Scene } from 'foldkit/test'
import { App, threadsApplication, type ShellMessage, type ShellModel } from '../src/web/main.ts'
import { paletteInitial, type PaletteContext, paletteView } from '../src/web/views/palette.ts'
import { loadPaletteTools, type PaletteTool, toolFormFor } from '../src/web/views/palette-tools.ts'
import { pageUrl } from './fixtures/url.ts'

/**
 * A palette row for an operation the stock web credential may not run: `tools.list` offers every exposed operation, the
 * server serves fewer, and the transport refuses the rest (`packages/transport/src/exposure.ts`). That refusal used to
 * reach the form as the raw wire error, ending in "add it to server.expose with `mao config set …`" — a config edit the
 * person reading a web page cannot make and did not ask for. It now names the operation, says this browser session may
 * not run it, and gives the one command that can.
 */

const context: PaletteContext = {
  threadId: 't1',
  runId: '',
  busy: false,
  pendingApproval: null,
  pendingReview: null,
  heldBudgets: [],
  composerOpen: false,
  canSend: false,
  canAttach: false,
  pluginPanels: [],
}

const tool: PaletteTool = {
  operation: 'accounts.list',
  kind: 'query',
  description: 'Every account.',
  readOnly: true,
  destructive: false,
  inputSchema: { type: 'object', properties: {} },
  outputSchema: {},
}

/** The refusal the transport sends for an operation outside this credential's grant, as `ensureExposed` builds it. */
const refused = new OperationDenied({
  operationId: 'accounts.list',
  by: 'transport',
  reason: 'accounts.list is not exposed by this server',
  hint: `Add accounts.list to server.expose with \`mao config set server.expose '["@default","accounts.list"]'\`, or call it in-process.`,
})

const message = 'accounts.list — this browser session may not run it. Run `mao accounts list` on the host.'

describe('a palette action this browser session may not run', () => {
  it.effect('is presented with the operation, the refusal and the command that can run it', () =>
    Effect.gen(function* () {
      const { failureOf } = yield* loadPaletteTools
      assert.strictEqual(failureOf(refused), message)
    }),
  )

  it.effect('keeps every other failure to its own description', () =>
    Effect.gen(function* () {
      const { failureOf } = yield* loadPaletteTools
      const guarded = new OperationDenied({ operationId: 'accounts.list', by: 'guard', reason: 'the policy refused it' })
      assert.strictEqual(failureOf(guarded), 'OperationDenied: the policy refused it', 'a policy denial is not a missing grant')
      assert.strictEqual(
        failureOf(new ResolutionError({ operationId: 'accounts.list', kind: 'MissingImpl', involved: [], message: 'nobody serves it' })),
        'ResolutionError: nobody serves it',
      )
      assert.strictEqual(failureOf(new Error('boom')), 'Request failed; retry, or reload the page.')
    }),
  )

  it.effect('renders on the form the person submitted, instead of the raw wire error', () =>
    Effect.gen(function* () {
      // The form's own code is a lazy chunk, fetched with the palette's first `tools.list`.
      const { failureOf } = yield* loadPaletteTools
      const opened: ShellModel = {
        ...threadsApplication.init(pageUrl()).model,
        palette: { ...paletteInitial, open: true, tools: [tool], form: toolFormFor(tool.operation) },
      }
      const update = (model: ShellModel, shellMessage: ShellMessage) => {
        const next = threadsApplication.update(model, shellMessage)
        return next.commands === undefined ? { model: next.model } : { model: next.model, commands: next.commands }
      }
      const view = (model: ShellModel, h: HtmlBuilder<ShellMessage>) =>
        paletteView(
          {
            model: model.palette,
            context,
            onQuery: value => App.Message.PaletteTyped({ value }),
            onMove: key => App.Message.PaletteMoved({ key }),
            onRun: action => App.Message.PaletteRan({ action }),
            onClose: App.Message.ClosedPalette(),
            onToolEdit: (key, value) => App.Message.PaletteToolEdited({ key, value }),
            onToolConfirm: App.Message.PaletteToolConfirmed(),
            onToolSubmit: App.Message.PaletteToolSubmitted(),
            onToolBack: App.Message.PaletteToolBack(),
          },
          h,
        )
      Scene.scene(
        { update, view },
        Scene.given(opened),
        // The Message the palette's RunTool path sends when the transport refuses the call.
        Scene.Subscription.emit(App.Message.PaletteFailed({ message: failureOf(refused) })),
        Scene.expect(Scene.selector('#tool-form [role="alert"]')).toHaveText(message),
        Scene.expect(Scene.selector('#palette-error')).not.toContainText('server.expose'),
      )
    }),
  )
})
