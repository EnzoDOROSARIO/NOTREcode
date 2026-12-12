import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { PanelParts } from '../src/panel.ts'

/**
 * DESIGN.md "Four states" as a plugin island draws them from `@notrecode/web-plugin/panel`: not read yet, reading,
 * read-and-nothing, failed. Each is its own sentence and each offers its one recovery.
 */

const Message = UiSchema.TaggedEnum({ Retried: {} })

const Model = Schema.Struct({ state: Schema.Literals(['unknown', 'reading', 'read', 'failed']), found: Schema.Number, retries: Schema.Number })

const Props = Schema.Struct({ state: Schema.Literals(['unknown', 'reading', 'read', 'failed']), found: Schema.Number })

const Sample = Html.component({ name: 'StatesSample', props: Props, model: Model, message: Message }).make({
  init: $ => $.set({ state: $.props.state, found: $.props.found, retries: 0 }),
  update: {
    Retried: $ => $.evolve({ state: 'reading', retries: $.model.retries + 1 }),
  },
  view: (h, model) =>
    h.section.attr('data-retries', String(model.retries)).children(
      model.state === 'unknown'
        ? PanelParts.unknown(h, { retry: Message.Retried() })
        : model.state === 'reading'
          ? PanelParts.loading(h, { label: 'Reading samples', rows: 2 })
          : model.state === 'failed'
            ? PanelParts.error(h, {
                message: 'Could not read the samples',
                recovery: 'Check the kernel is running, then Retry.',
                action: { label: 'Retry', onPress: Message.Retried() },
              })
            : model.found === 0
              ? PanelParts.empty(h, { title: 'No sample yet' })
              : h.p.attr('data-found', String(model.found)).children(`${model.found} samples`),
    ),
})

describe('the four states a plugin island draws', () => {
  it.effect('not read yet says Unknown with a Retry, never a blank or a zero; Retry starts the read', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Sample, { state: 'unknown', found: 0 })
      s.expect(Locator.attr('data-panel-unknown')).toHaveText('UnknownRetry')
      s.expect(Locator.attr('data-panel-empty')).toBeAbsent()
      s.click(Locator.inside(Locator.attr('data-panel-unknown'), Locator.tag('button')))
      s.expect(Locator.attr('data-panel-loading')).toHaveAttribute('aria-busy', 'true')
      s.expect(Locator.attr('data-retries', '1')).toExist()
    }),
  )

  it.effect('a failed read says what failed and how to recover, and its action recovers', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Sample, { state: 'failed', found: 0 })
      s.expect(Locator.attr('role', 'alert')).toExist()
      s.expect(Locator.attr('data-panel-error-message')).toHaveText('Could not read the samples')
      s.expect(Locator.attr('data-panel-error-recovery')).toHaveText('Check the kernel is running, then Retry.')
      s.click(Locator.inside(Locator.attr('role', 'alert'), Locator.tag('button')))
      s.expect(Locator.attr('data-retries', '1')).toExist()
      s.expect(Locator.attr('data-panel-loading')).toExist()
    }),
  )

  it.effect('read and nothing is the one state that says so', () =>
    Effect.gen(function* () {
      const none = yield* HtmlScene.make(Sample, { state: 'read', found: 0 })
      none.expect(Locator.attr('data-panel-empty')).toHaveText('No sample yet')
      none.expect(Locator.attr('role', 'alert')).toBeAbsent()
      const two = yield* HtmlScene.make(Sample, { state: 'read', found: 2 })
      two.expect(Locator.attr('data-panel-empty')).toBeAbsent()
      two.expect(Locator.attr('data-found', '2')).toExist()
    }),
  )
})
