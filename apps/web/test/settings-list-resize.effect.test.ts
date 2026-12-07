// @vitest-environment happy-dom
import { BrowserHost, Html } from '@effect/ui/html'
import { UiSchema } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { SettingsSectionsMessage as SettingsSectionsPartMessage, SettingsSectionsPart } from '../src/web/shell/settings-sections-part.ts'
import { SettingsContentHandle, SettingsListSplitter } from '../src/web/views/settings-splitters.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * The boundary between Settings' section list and the shown section is a splitter, as VS Code's settings editor has one:
 * drag it, nudge it with the arrows, press Home (or double-click) for the default. Each Settings panel instance keeps
 * its own width, so two of them resized apart stay apart.
 */

const divider = '[data-part="settings-list-splitter"]'

const DividerMessage = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })

/** A host drawing the divider alone: its Model is the width it last heard, and every width it heard. */
const DividerHost = Html.component({
  name: 'SettingsDividerHost',
  model: Schema.Struct({ width: Schema.Number, heard: Schema.Array(Schema.NullOr(Schema.Number)) }),
  message: DividerMessage,
}).make({
  init: $ => $.set({ width: 300, heard: [] }),
  update: {
    Resized: ($, { width }) => $.set({ width: width ?? 300, heard: [...$.model.heard, width] }),
  },
  view: (h, model) =>
    h.div
      .attr('data-settings-layout', '')
      .attr('data-width', String(model.width))
      .attr('data-heard', JSON.stringify(model.heard))
      .children(
        SettingsListSplitter(h, {
          props: { width: model.width, min: 180, max: 440 },
          onEmit: event => DividerMessage.Resized({ width: event.width }),
        }),
      ),
})

/** The widths the divider reported, in order: the host keeps them on its root's attribute. */
const heard = (element: Element): string | null | undefined => element.querySelector('[data-heard]')?.getAttribute('data-heard')

const mounted = Effect.gen(function* () {
  const element = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const created = document.createElement('div')
      document.body.append(created)
      return created
    }),
    created => Effect.sync(() => created.remove()),
  )
  yield* BrowserHost.mountEffect(DividerHost, {}, element, { head: false })
  yield* appeared(element, divider)
  return element
})

describe('web: Settings section list width', () => {
  it.effect('a drag on the boundary resizes it, and a double-click goes back to the default', () =>
    Effect.gen(function* () {
      const element = yield* mounted
      const handle = element.querySelector(divider)
      assert.instanceOf(handle, HTMLElement)
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 300, button: 0 }))
      // The pointer leaves the 5 px strip: the drag keeps resizing until it is released.
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 344 }))
      yield* appeared(element, '[data-width="344"]')
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 344 }))
      handle.dispatchEvent(new PointerEvent('dblclick', { bubbles: true, cancelable: true }))
      yield* appeared(element, '[data-width="300"]')
      assert.strictEqual(heard(element), '[344,null]', 'the double-click goes back to the default, as Home does')
    }),
  )

  it.effect('the arrows nudge it, and Home goes back to the default', () =>
    Effect.gen(function* () {
      const element = yield* mounted
      const handle = yield* appeared(element, divider)
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      yield* appeared(element, '[data-width="316"]')
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true, cancelable: true }))
      yield* appeared(element, '[data-width="252"]')
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
      yield* appeared(element, '[data-width="300"]')
      assert.strictEqual(heard(element), '[316,252,null]')
    }),
  )

  it.effect('each Settings panel instance keeps its own width, and the default is 260 px', () =>
    Effect.sync(() => {
      const start = SettingsSectionsPart.init()
      assert.strictEqual(SettingsSectionsPart.columns(start, 'p1'), '260px 5px minmax(0, 1fr)')
      const first = SettingsSectionsPart.update(start, SettingsSectionsPartMessage.Resized({ panel: 'p1', width: 344 }))
      const both = SettingsSectionsPart.update(first.model, SettingsSectionsPartMessage.Resized({ panel: 'p2', width: 200 }))
      assert.strictEqual(SettingsSectionsPart.columns(both.model, 'p1'), '344px 5px minmax(0, 1fr)')
      assert.strictEqual(SettingsSectionsPart.columns(both.model, 'p2'), '200px 5px minmax(0, 1fr)', 'the second panel keeps its own')
      assert.strictEqual(SettingsSectionsPart.columns(both.model, 'p3'), '260px 5px minmax(0, 1fr)', 'one that never resized keeps the default')
      // Clamped to what a person can still read, and to the widest a section list is worth.
      const narrow = SettingsSectionsPart.update(both.model, SettingsSectionsPartMessage.Resized({ panel: 'p1', width: 20 }))
      assert.strictEqual(SettingsSectionsPart.columns(narrow.model, 'p1'), '180px 5px minmax(0, 1fr)')
      const wide = SettingsSectionsPart.update(narrow.model, SettingsSectionsPartMessage.Resized({ panel: 'p1', width: 4000 }))
      assert.strictEqual(SettingsSectionsPart.columns(wide.model, 'p1'), '440px 5px minmax(0, 1fr)')
      const reset = SettingsSectionsPart.update(wide.model, SettingsSectionsPartMessage.Resized({ panel: 'p1', width: null }))
      assert.strictEqual(SettingsSectionsPart.columns(reset.model, 'p1'), '260px 5px minmax(0, 1fr)')
      assert.strictEqual(SettingsSectionsPart.columns(reset.model, 'p2'), '200px 5px minmax(0, 1fr)', 'resetting one leaves the other')
    }),
  )

  /**
   * Owner r70 #4: the shown section's content was a narrow fixed column on a big screen. Its right edge is a handle: the
   * centred content grows both ways from its middle as it is dragged, each panel keeps its own width, and a reload
   * opens it as it was left.
   */
  it.effect('a drag on the content’s right edge sets its width from the middle, and a double-click goes back to the default', () =>
    Effect.gen(function* () {
      const element = document.createElement('div')
      document.body.append(element)
      const ContentHost = Html.component({
        name: 'SettingsContentHost',
        model: Schema.Struct({ width: Schema.Number, heard: Schema.Array(Schema.NullOr(Schema.Number)) }),
        message: DividerMessage,
      }).make({
        init: $ => $.set({ width: 880, heard: [] }),
        update: { Resized: ($, { width }) => $.set({ width: width ?? 880, heard: [...$.model.heard, width] }) },
        view: (h, model) =>
          h.div
            .attr('data-settings-page', '')
            .attr('data-width', String(model.width))
            .attr('data-heard', JSON.stringify(model.heard))
            .children(
              SettingsContentHandle(h, { props: { width: model.width, min: 560, max: 2400 }, onEmit: event => DividerMessage.Resized({ width: event.width }) }),
            ),
      })
      yield* BrowserHost.mountEffect(ContentHost, {}, element, { head: false })
      const handle = yield* appeared(element, '[data-part="settings-content-handle"]')
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 440, button: 0 }))
      // The page measures 0 px wide in this DOM, its middle at 0: a pointer at 600 asks for 1200 px.
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 600 }))
      yield* appeared(element, '[data-width="1200"]')
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 600 }))
      handle.dispatchEvent(new PointerEvent('dblclick', { bubbles: true, cancelable: true }))
      yield* appeared(element, '[data-width="880"]')
      assert.strictEqual(heard(element), '[1200,null]')
      element.remove()
    }).pipe(Effect.scoped),
  )

  it.effect('each panel keeps its own content width, clamped, and a reload opens both widths as they were left', () =>
    Effect.gen(function* () {
      globalThis.localStorage.removeItem('maocode.settings.widths')
      const start = SettingsSectionsPart.init()
      assert.deepStrictEqual(start.contentWidths, {})
      const first = SettingsSectionsPart.update(start, SettingsSectionsPartMessage.ResizedContent({ panel: 'p1', width: 1300 }))
      const both = SettingsSectionsPart.update(first.model, SettingsSectionsPartMessage.ResizedContent({ panel: 'p2', width: 100 }))
      assert.deepStrictEqual(both.model.contentWidths, { p1: 1300, p2: 560 }, 'the second panel keeps its own, clamped to the narrowest')
      const listed = SettingsSectionsPart.update(both.model, SettingsSectionsPartMessage.Resized({ panel: 'p1', width: 300 }))
      for (const command of listed.commands) if (command._tag === 'Effect' && command.name === 'RememberSettingsWidths') yield* command.effect
      const reloaded = SettingsSectionsPart.init()
      assert.deepStrictEqual(reloaded.contentWidths, { p1: 1300, p2: 560 })
      assert.strictEqual(SettingsSectionsPart.columns(reloaded, 'p1'), '300px 5px minmax(0, 1fr)')
      const reset = SettingsSectionsPart.update(reloaded, SettingsSectionsPartMessage.ResizedContent({ panel: 'p1', width: null }))
      assert.deepStrictEqual(reset.model.contentWidths, { p2: 560 }, 'resetting one leaves the other')
      globalThis.localStorage.removeItem('maocode.settings.widths')
    }),
  )
})
