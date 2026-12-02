// @vitest-environment happy-dom
import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { AgentInfo } from '@maocode/agent-loop/contracts'
import type { ModelInfo } from '@maocode/models/contracts'
import { Effect } from 'effect'
import { PickerEvents, PickerMessage, PickerPanel } from '../src/web/views/picker-component.ts'
import { type PickerFacts, pickerChannel } from '../src/web/views/picker-facts.ts'
import { pickerInitial } from '../src/web/views/picker.ts'

/**
 * The agent and model picker as an Effect UI component (`plans/work/effect-ui-phase4.md`, 3b.5): the shell's picker
 * state published on the page's channel, drawn, and the keys, the query and the pick reported back.
 */

const agent = (id: string, model: string | null = 'scripted/default'): AgentInfo => ({
  id,
  description: '',
  model,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 10,
  isDefault: id === 'default',
})

const model = (id: string, available: boolean): ModelInfo => ({ id, provider: id.split('/')[0] ?? id, available, price: null })

const facts = (seed: Partial<PickerFacts['picker']> = {}): PickerFacts => ({
  picker: {
    ...pickerInitial,
    open: true,
    agents: [agent('default'), agent('reviewer', null)],
    models: [model('scripted/alt', true), model('anthropic/claude', false)],
    ...seed,
  },
  selectedAgent: 'default',
  selectedModel: 'scripted/default',
  selectedEffort: '',
})

describe('the picker draws the shell’s picker state', () => {
  it.effect('agents then models, the current agent marked, and an unavailable model unpickable', () =>
    Effect.gen(function* () {
      pickerChannel.publish(facts())
      const s = yield* HtmlScene.make(PickerPanel, {})
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('data-value', 'agent:default')).toHaveAttribute('data-selected', 'true')
      s.expect(Locator.attr('data-value', 'agent:default')).toHaveAttribute('data-active', 'true')
      s.expect(Locator.attr('data-value', 'model:anthropic/claude')).toHaveAttribute('disabled', '')
      s.click(Locator.attr('data-value', 'model:scripted/alt')).emitted(PickerEvents.Ran({ key: 'model:scripted/alt' }))
    }),
  )

  it.effect('the arrows move through the available rows, Enter picks the highlighted one, Escape closes', () =>
    Effect.gen(function* () {
      pickerChannel.publish(facts())
      const s = yield* HtmlScene.make(PickerPanel, {})
      s.resolve(HtmlCommand.Focus, { found: true })
      s.keydown(Locator.attr('id', 'picker-search'), 'ArrowDown').emitted(PickerEvents.Moved({ key: 'agent:reviewer' }))
      s.subscription('facts', PickerMessage.Received({ facts: facts({ active: 'agent:reviewer' }) }))
      s.keydown(Locator.attr('id', 'picker-search'), 'Enter').emitted(PickerEvents.Ran({ key: 'agent:reviewer' }))
      s.keydown(Locator.attr('id', 'model-picker'), 'Escape').emitted(PickerEvents.Closed())
    }),
  )

  it.effect('a query filters the rows and reports itself; nothing matching says so', () =>
    Effect.gen(function* () {
      pickerChannel.publish(facts())
      const s = yield* HtmlScene.make(PickerPanel, {})
      s.resolve(HtmlCommand.Focus, { found: true })
      s.type(Locator.attr('id', 'picker-search'), 'zzz').emitted(PickerEvents.Typed({ value: 'zzz' }))
      s.expect(Locator.attr('id', 'picker-empty')).toHaveText('No agents or models match.')
    }),
  )
})
