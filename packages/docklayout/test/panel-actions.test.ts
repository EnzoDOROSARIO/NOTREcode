// @vitest-environment happy-dom
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { IslandParams } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { documentVersion, emptyLayout, type Layout, Layouts } from '../src/layout/index.ts'
import { createRegistry } from '../src/ui/body.ts'
import { LayoutMessage, LayoutModel } from '../src/ui/model.ts'
import { FocusSelector, LoadLayout, LoadPresets, makeLayoutPart } from '../src/ui/update.ts'
import { makeLayoutView, type PanelHeaderAction } from '../src/ui/view.ts'
import { emptyDocument, registerDemoKinds } from './ui-host.ts'

/**
 * A view's own actions in the frame round it (owner round 29, VS Code's view title actions): the host names them per
 * panel, the layout draws the primary ones as icon buttons in a sidebar's title bar (two at most) and at the end of a
 * strip (three at most), and folds every other one into that bar's ⋯ menu. A disabled one stays drawn with its reason as
 * its tip, so the bar never jumps. A panel naming none draws none.
 */

/** `p0` (thread t1) in the centre and `p2` (thread t3) in the left sidebar; t2 names no actions. */
const arranged = (): Layout => {
  const first = Layouts.openPanel(emptyLayout, { kind: 'thread', params: { threadId: 't1' } })
  const docked = Layouts.openPanel(first, { kind: 'thread', params: { threadId: 't3' }, to: { _tag: 'Dock', side: 'left', index: 0 } })
  return Layouts.focusGroup(docked, { group: 'g1' })
}

const host = (options: { readonly phone?: boolean } = {}) => {
  const registry = createRegistry<IslandParams>()
  registerDemoKinds(registry)
  const part = makeLayoutPart({ registry, defaultDocument: emptyDocument })
  const view = makeLayoutView(registry)
  return Html.component({ name: 'PanelActionsHost', model: LayoutModel, message: LayoutMessage }).make({
    init: $ => {
      const started = part.layoutInit()
      const model = options.phone === true ? part.layoutUpdate(started.model, LayoutMessage.ChangedViewport({ phone: true })).model : started.model
      return $.set(model).run(...started.commands)
    },
    update: ($, message) => {
      const next = part.layoutUpdate($.model, message)
      return $.set(next.model).run(...next.commands)
    },
    view: (h, model) =>
      view(h, model, {
        wrap: message => message,
        panelActions: (panel): ReadonlyArray<PanelHeaderAction<LayoutMessage>> =>
          panel.params['threadId'] === 't2'
            ? []
            : [
                {
                  id: 'start',
                  title: 'Start a process',
                  icon: 'start-icon',
                  primary: true,
                  disabled: undefined,
                  message: LayoutMessage.ClosedTab({ panel: panel.id }),
                },
                {
                  id: 'preview',
                  title: 'Open preview',
                  icon: 'preview-icon',
                  primary: true,
                  disabled: 'Focus a thread first',
                  message: LayoutMessage.ClosedTab({ panel: panel.id }),
                },
                {
                  id: 'extra',
                  title: 'Restart a process',
                  icon: undefined,
                  primary: true,
                  disabled: undefined,
                  message: LayoutMessage.ClosedTab({ panel: panel.id }),
                },
                {
                  id: 'restart',
                  title: 'Stop every process',
                  icon: undefined,
                  primary: false,
                  disabled: undefined,
                  message: LayoutMessage.ClosedTab({ panel: panel.id }),
                },
              ],
      }),
  })
}

const inline = (scope: Locator.Locator, id?: string) => Locator.inside(scope, Locator.attr('data-wb-panel-action', id))
const strip = Locator.attr('data-wb-group', 'g1')
const dock = Locator.attr('data-wb-dock', 'left')

describe('panel header actions', () => {
  it.effect('draws a panel’s primary actions in its strip and its sidebar bar, and folds the rest into ⋯', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host(), {})
      s.resolve(LoadLayout, LayoutMessage.Restored({ document: { version: documentVersion, layout: arranged(), states: {} }, notice: '' }))
        // The centre strip fits three primaries; the sidebar's bar two.
        .expect(inline(strip))
        .toHaveCount(3)
        .expect(inline(dock))
        .toHaveCount(2)
        .expect(inline(strip, 'start'))
        .toHaveAttribute('aria-label', 'Start a process')
        .expect(inline(strip, 'start'))
        .toHaveAttribute('data-tip', 'Start a process')
        // Disabled, it stays in its place and says why.
        .expect(inline(strip, 'preview'))
        .toHaveAttribute('aria-disabled', 'true')
        .expect(inline(strip, 'preview'))
        .toHaveAttribute('data-tip', 'Focus a thread first')
        .expect(inline(strip, 'restart'))
        .toBeAbsent()
        .expect(inline(dock, 'extra'))
        .toBeAbsent()
        // The sidebar's ⋯ lists what its bar has no room for, before its own entries.
        .click(Locator.inside(dock, Locator.attr('data-wb-menu', 'g3')))
        .resolve(LoadPresets, LayoutMessage.LoadedPresets({ presets: [] }))
        .expect(Locator.inside(dock, Locator.attr('data-wb-panel-action-item', 'extra')))
        .toExist()
        .expect(Locator.inside(dock, Locator.attr('data-wb-panel-action-item', 'restart')))
        .toExist()
        .click(Locator.inside(strip, Locator.attr('data-wb-menu', 'g1')))
        .resolve(LoadPresets, LayoutMessage.LoadedPresets({ presets: [] }))
        .expect(Locator.inside(strip, Locator.attr('data-wb-panel-action-item', 'restart')))
        .toExist()
        .expect(Locator.inside(strip, Locator.attr('data-wb-panel-action-item', 'start')))
        .toBeAbsent()
    }),
  )

  it.effect('runs an action’s message on a press, none for a disabled one, and draws none for a panel naming none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host(), {})
      const withPlain = Layouts.openPanel(arranged(), { kind: 'thread', params: { threadId: 't2' }, to: { _tag: 'Root', edge: 'right' } })
      s.resolve(LoadLayout, LayoutMessage.Restored({ document: { version: documentVersion, layout: withPlain, states: {} }, notice: '' }))
        .expect(inline(Locator.attr('data-wb-group', 'g5')))
        .toHaveCount(0)
        .click(inline(strip, 'preview'))
        .expect(Locator.attr('data-wb-tab', 'p0'))
        .toExist()
        .click(inline(strip, 'start'))
        .resolve(FocusSelector, LayoutMessage.FocusedElement())
        .expect(Locator.attr('data-wb-tab', 'p0'))
        .toBeAbsent()
    }),
  )

  it.effect('on a phone, draws the shown view’s first primary in the switcher row and the rest behind its ⋯', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host({ phone: true }), {})
      const row = Locator.attr('data-wb-phone-actions')
      s.resolve(LoadLayout, LayoutMessage.Restored({ document: { version: documentVersion, layout: arranged(), states: {} }, notice: '' }))
        .expect(inline(row))
        .toHaveCount(1)
        .click(Locator.inside(row, Locator.attr('data-wb-menu', 'phone-actions')))
        .expect(Locator.inside(row, Locator.attr('data-wb-panel-action-item', 'restart')))
        .toExist()
        .expect(Locator.inside(row, Locator.attr('data-wb-panel-action-item', 'preview')))
        .toExist()
    }),
  )
})
