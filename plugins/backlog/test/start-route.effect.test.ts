import { Component } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { PickerCatalog } from '@notrecode/models/picker-rows'
import { SelectField, SelectFieldEvents } from '@notrecode/web-plugin/select-field'
import { Effect } from 'effect'
import { LoadStartChoices, RememberStartRoute, StartRouteEvents, StartRouteMessage, StartRouteNoDeps } from '../src/ui/start-route.ts'

const account = (id: string, name: string, left: number) => ({ id, name, kind: 'subscription', provider: 'openai', left, unavailable: '', reset: null })

const catalog: PickerCatalog = {
  agents: [
    {
      id: 'codex',
      name: 'Codex',
      isDefault: false,
      external: true,
      available: true,
      modelChoices: [{ id: 'gpt-6-sol', accounts: ['codex-emialex', 'codex-work'], available: true }],
    },
  ],
  models: [],
  accounts: [account('codex-emialex', 'Codex Emialex', 20), account('codex-work', 'Codex Work', 80)],
}

const confirm = Locator.attr('id', 'backlog-start-confirm-x2ct')
const runs = Locator.attr('id', 'backlog-start-runs-x2ct')

describe('what a backlog item’s Start agent runs on', () => {
  it.effect('with nothing picked before, Start waits for a model; a pick names its account and starts on exactly that', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartRouteNoDeps, { item: 'x2ct' })
      s.resolve(LoadStartChoices, StartRouteMessage.Loaded({ catalog, chains: [], prefill: null }))
        .expect(confirm)
        .toBeDisabled()
        .expect(runs)
        .toHaveText('Pick a model to start.')
      const route = { model: 'codex/gpt-6-sol', account: 'codex-work', effort: null }
      s.childEmit(SelectField, 'model', SelectFieldEvents.Changed({ value: 'choice:codex:gpt-6-sol' }))
        .expect(runs)
        .toHaveText('Runs codex/gpt-6-sol on Codex Work.')
        .click(confirm)
        .expectExact(RememberStartRoute.make({ route }))
        .emitted(StartRouteEvents.Chose({ route }))
        .resolve(RememberStartRoute, Component.noop)
    }),
  )

  it.effect('starts from the last pick with its account and effort, and names the models a failure moves to', () =>
    Effect.gen(function* () {
      const prefill = { model: 'codex/gpt-6-sol', account: 'codex-emialex', effort: 'high' as const }
      const s = yield* HtmlScene.make(StartRouteNoDeps, { item: 'x2ct' })
      s.resolve(LoadStartChoices, StartRouteMessage.Loaded({ catalog, chains: [['codex/gpt-6-sol', 'anthropic/claude-opus-5-5']], prefill }))
        .expect(runs)
        .toHaveText('Runs codex/gpt-6-sol on Codex Emialex at high effort, then anthropic/claude-opus-5-5.')
        .click(confirm)
        .expectExact(RememberStartRoute.make({ route: prefill }))
        .emitted(StartRouteEvents.Chose({ route: prefill }))
        .resolve(RememberStartRoute, Component.noop)
    }),
  )
})
