// @vitest-environment happy-dom
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { UiSchema } from '@effect/ui'
import { Effect, Schema } from 'effect'
import { Link } from '../src/link.ts'

const Intent = Schema.Literals(['current', 'newTab', 'split'])

const Message = UiSchema.TaggedEnum({
  Activated: { intent: Intent, from: Schema.String },
})

const Model = Schema.Struct({ last: Schema.String })

const Sample = Html.component({ name: 'LinkSample', model: Model, message: Message }).make({
  init: $ => $.set({ last: '' }),
  update: {
    Activated: ($, { intent, from }) => $.evolve({ last: `${intent}:${from}` }),
  },
  view: (h, model) =>
    h.div.attr('data-last', model.last).children(
      Link.on(h.div.attr('data-link', ''), {
        activate: intent => Message.Activated({ intent, from: 'link' }),
      }).children('Plugin'),
      Link.on(h.button.attr('type', 'button').attr('data-button', ''), {
        as: 'button',
        activate: intent => Message.Activated({ intent, from: 'button' }),
      }).children('Open'),
    ),
})

const pointer = (
  overrides: {
    readonly button?: number
    readonly shift?: boolean
    readonly ctrl?: boolean
    readonly alt?: boolean
    readonly meta?: boolean
    readonly pointerType?: string
  } = {},
) => ({
  button: 0,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  pointerType: 'mouse',
  ...overrides,
})

describe('the shared link activation', () => {
  it('maps pointer and keyboard gestures to one intent', () => {
    assert.strictEqual(Link.intent({ button: 0 }), 'current')
    assert.strictEqual(Link.intent({ meta: true }), 'newTab')
    assert.strictEqual(Link.intent({ ctrl: true }), 'newTab')
    assert.strictEqual(Link.intent({ button: 1 }), 'newTab')
    assert.strictEqual(Link.intent({ shift: true }), 'split')
    assert.strictEqual(Link.intent({ alt: true }), undefined)
    assert.strictEqual(Link.intent({ button: 2 }), undefined)
    assert.strictEqual(Link.keyIntent({ key: 'Enter', shift: false, ctrl: false, meta: false, alt: false, composing: false, repeat: false }), 'current')
    assert.strictEqual(Link.keyIntent({ key: ' ', shift: false, ctrl: false, meta: false, alt: false, composing: false, repeat: false }), 'current')
    assert.strictEqual(Link.keyIntent({ key: 'Enter', shift: false, ctrl: false, meta: true, alt: false, composing: false, repeat: false }), 'newTab')
    assert.strictEqual(Link.keyIntent({ key: 'Enter', shift: true, ctrl: false, meta: false, alt: false, composing: false, repeat: false }), 'split')
  })

  it('rewrites thread.open and panel.open commands for the intent', () => {
    assert.deepStrictEqual(Link.command({ command: 'thread.open', input: { threadId: 't1', title: 'T' } }, 'current'), {
      command: 'thread.open',
      input: { threadId: 't1', title: 'T' },
    })
    assert.deepStrictEqual(Link.command({ command: 'thread.open', input: { threadId: 't1', title: 'T' } }, 'newTab'), {
      command: 'thread.open',
      input: { threadId: 't1', title: 'T', newTab: true, background: true },
    })
    assert.deepStrictEqual(Link.command({ command: 'panel.open', input: { kind: 'discover' } }, 'split'), {
      command: 'panel.open',
      input: { kind: 'discover', beside: true },
    })
    assert.deepStrictEqual(Link.command({ command: 'settings.section', input: { section: 'general' } }, 'newTab'), {
      command: 'settings.section',
      input: { section: 'general' },
    })
  })

  it.effect('binds plain, modifier, middle-click and keyboard activations on links and buttons', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Sample, {})
      s.click(Locator.attr('data-link', '')).expect(Locator.attr('data-last', 'current:link'))
      s.fire(Locator.attr('data-link', ''), 'click', pointer({ meta: true })).expect(Locator.attr('data-last', 'newTab:link'))
      s.fire(Locator.attr('data-link', ''), 'click', pointer({ ctrl: true })).expect(Locator.attr('data-last', 'newTab:link'))
      s.fire(Locator.attr('data-link', ''), 'click', pointer({ shift: true })).expect(Locator.attr('data-last', 'split:link'))
      s.fire(Locator.attr('data-link', ''), 'pointerdown', pointer({ button: 1 })).expect(Locator.attr('data-last', 'newTab:link'))
      s.fire(Locator.attr('data-link', ''), 'keydown', { key: 'Enter' }).expect(Locator.attr('data-last', 'current:link'))
      s.fire(Locator.attr('data-link', ''), 'keydown', { key: ' ' }).expect(Locator.attr('data-last', 'current:link'))
      s.fire(Locator.attr('data-link', ''), 'keydown', { key: 'Enter', meta: true }).expect(Locator.attr('data-last', 'newTab:link'))
      s.fire(Locator.attr('data-link', ''), 'keydown', { key: 'Enter', shift: true }).expect(Locator.attr('data-last', 'split:link'))
      s.click(Locator.attr('data-button', '')).expect(Locator.attr('data-last', 'current:button'))
      s.fire(Locator.attr('data-button', ''), 'click', pointer({ meta: true })).expect(Locator.attr('data-last', 'newTab:button'))
      s.fire(Locator.attr('data-button', ''), 'pointerdown', pointer({ button: 1 })).expect(Locator.attr('data-last', 'newTab:button'))
      s.fire(Locator.attr('data-button', ''), 'keydown', { key: 'Enter', meta: true }).expect(Locator.attr('data-last', 'newTab:button'))
      s.expect(Locator.attr('data-link', '')).toHaveAttribute('role', 'link')
      s.expect(Locator.attr('data-link', '')).toHaveAttribute('tabindex', '0')
    }),
  )
})
