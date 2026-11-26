import { describe, it } from '@effect/vitest'
import { Scene } from 'foldkit/test'
import { body as pluginsBody } from '../src/web/views/plugins-body.ts'
import { type Model as PluginsModel } from '../src/web/views/plugins.ts'
import { OpenedInstall as PluginsOpenedInstall } from '../src/web/views/plugins.ts'
import { body as tracesBody } from '../src/web/views/traces-body.ts'
import { StartedThread as TracesStartedThread } from '../src/web/views/traces.ts'
import { type Model as TracesModel } from '../src/web/views/traces.ts'
import { body as usageBody } from '../src/web/views/usage-body.ts'
import { StartedThread as UsageStartedThread } from '../src/web/views/usage.ts'
import { type Model as UsageModel } from '../src/web/views/usage.ts'

/**
 * VISION §2.15: every empty view offers one next action. Each case starts from the empty Model, finds the one action the
 * view offers there, and clicks it: the assertion is the OutMessage that click sends to the shell (its handler is
 * `empty-states-shell.test.ts`).
 */

/** A body's view, refused when a body that must have one lost it: Scene renders through it. */
const viewOf = <View>(body: { readonly view?: View }): View => {
  if (body.view === undefined) throw new Error('the body has no view')
  return body.view
}

const usageModel = (fields: Partial<UsageModel> = {}): UsageModel => ({ byThread: [], byModel: [], error: '', ...fields })
const pluginsModel = (fields: Partial<PluginsModel> = {}): PluginsModel => ({
  entries: [],
  restoreFiles: false,
  generation: 0,
  changed: [],
  lastOutcome: null,
  error: '',
  ...fields,
})
const tracesModel = (fields: Partial<TracesModel> = {}): TracesModel => ({
  available: 'on',
  traces: [],
  selected: null,
  inspection: null,
  runId: '',
  busy: false,
  error: '',
  ...fields,
})

const usageView = viewOf(usageBody)
const pluginsView = viewOf(pluginsBody)
const tracesView = viewOf(tracesBody)

describe('web: every empty view offers one next action (Scene)', () => {
  it('usage with no call recorded offers Start a thread, which the shell turns into a new thread', () => {
    Scene.scene(
      { update: usageBody.update, view: (model: UsageModel, h) => usageView(model, { titles: {} }, h) },
      Scene.given(usageModel()),
      Scene.expect(Scene.text('No model calls recorded per thread yet.')).toExist(),
      Scene.expect(Scene.role('button', { name: 'Start a thread' })).toExist(),
      Scene.click(Scene.role('button', { name: 'Start a thread' })),
      Scene.expectOutMessage(UsageStartedThread.make({})),
    )
  })

  it('plugins with no version loaded offers Install a plugin, which the shell opens the manager with', () => {
    Scene.scene(
      { update: pluginsBody.update, view: pluginsView },
      Scene.given(pluginsModel()),
      Scene.expect(Scene.text('No plugin versions loaded from the home plugin directory.')).toExist(),
      Scene.expect(Scene.role('button', { name: 'Install a plugin' })).toExist(),
      Scene.click(Scene.role('button', { name: 'Install a plugin' })),
      Scene.expectOutMessage(PluginsOpenedInstall.make({})),
    )
  })

  it('traces with no stored trace offers Start a thread', () => {
    Scene.scene(
      { update: tracesBody.update, view: tracesView },
      Scene.given(tracesModel()),
      Scene.expect(Scene.text('No stored traces yet: run something.')).toExist(),
      Scene.expect(Scene.role('button', { name: 'Start a thread' })).toExist(),
      Scene.click(Scene.role('button', { name: 'Start a thread' })),
      Scene.expectOutMessage(TracesStartedThread.make({})),
    )
  })
})
