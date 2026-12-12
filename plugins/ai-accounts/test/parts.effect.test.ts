// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import type { AccountModelRow } from '../src/panel-contracts.ts'
import { AccountParts } from '../src/ui/parts.ts'

/**
 * The parts another page draws (`@notrecode/ai-accounts/ui-parts`): a model picker in a setting lists an account's models
 * with `AccountParts.modelRow`, and a press picks one.
 */

const row = (id: string, over: Partial<AccountModelRow> = {}): AccountModelRow => ({
  id,
  efforts: ['low', 'medium', 'high'],
  effort: null,
  autoEffort: null,
  contextWindow: 272_000,
  contextWindowChoices: [],
  contextWindowOverride: null,
  shown: true,
  favorite: false,
  custom: false,
  overridden: false,
  ...over,
})

const rows = [row('gpt-6-luna', { favorite: true, effort: 'high' }), row('gpt-5.5', { contextWindowOverride: 128_000 })]

const Message = UiSchema.TaggedEnum({ Picked: { model: Schema.String } })
const Def = Html.component({ name: 'ModelPicker', model: Schema.Struct({ picked: Schema.String }), message: Message })

const Picker = Def.make({
  init: $ => $.set({ picked: 'gpt-6-luna' }),
  update: { Picked: ($, { model }) => $.evolve({ picked: model }) },
  view: (h, model) =>
    h.div
      .attr('role', 'listbox')
      .children(
        ...rows.map(each =>
          AccountParts.modelRow(h, { row: each, kind: 'codex', selected: model.picked === each.id, onPick: Message.Picked({ model: each.id }) }),
        ),
      ),
})

describe('ai-accounts ui parts', () => {
  it.effect('scene: a model picker lists the rows with their effort and window, and a press picks one', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Picker, {})
      s.expect(Locator.attr('data-model-row', 'gpt-6-luna'))
        .toHaveAttribute('aria-selected', 'true')
        .expect(Locator.attr('data-model-row', 'gpt-6-luna'))
        .toHaveText(/★.*gpt-6-luna.*High · 272k/)
        .expect(Locator.attr('data-model-row', 'gpt-5.5'))
        .toHaveText(/gpt-5\.5.*128k/)
        .click(Locator.attr('data-model-row', 'gpt-5.5'))
        .expect(Locator.attr('data-model-row', 'gpt-5.5'))
        .toHaveAttribute('aria-selected', 'true')
    }),
  )
})
