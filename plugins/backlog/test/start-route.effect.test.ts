// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { ModelPicker } from '@notrecode/models/ui/picker'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import { LoadStartChoices, RememberStartRoute, StartRouteEvents, StartRouteMessage, StartRouteNoDeps } from '../src/ui/start-route.ts'

const noPick = { agent: '', model: '', effort: '', account: '', accountName: '' }
const confirm = Locator.attr('id', 'backlog-start-confirm-x2ct')
const runs = Locator.attr('id', 'backlog-start-runs-x2ct')

/** What the composer's picker reports for a pick. */
const applied = (pick: typeof noPick) => IslandEvents.RunCommand({ command: 'picker.applied', input: { ...pick } })

describe('what a backlog item’s Start agent runs on', () => {
  it.effect('with nothing picked before, Start waits for a pick in the composer’s picker, and starts on exactly that', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartRouteNoDeps, { item: 'x2ct' })
      s.resolve(LoadStartChoices, StartRouteMessage.Loaded({ prefill: noPick, chains: [] }))
        .expect(confirm)
        .toBeDisabled()
        .expect(runs)
        .toHaveText('Pick a model to start.')
      const pick = { agent: 'codex', model: 'codex/gpt-6-sol', effort: '', account: 'codex-work', accountName: 'Codex Work' }
      s.childEmit(ModelPicker, 'picker-x2ct', applied(pick)).expect(runs).toHaveText('Runs codex/gpt-6-sol on Codex Work.')
      const route = { model: 'codex/gpt-6-sol', account: 'codex-work', effort: null, pickedBy: 'person' as const }
      s.click(confirm).expectExact(RememberStartRoute.make({ pick })).emitted(StartRouteEvents.Chose({ route })).resolve(RememberStartRoute, Component.noop)
    }),
  )

  it.effect('starts from the prefill with its account and effort, and names the models a failure moves to', () =>
    Effect.gen(function* () {
      const prefill = { agent: 'default', model: 'openai/gpt-6', effort: 'high', account: 'openai-key', accountName: 'OpenAI key' }
      const s = yield* HtmlScene.make(StartRouteNoDeps, { item: 'x2ct' })
      s.resolve(LoadStartChoices, StartRouteMessage.Loaded({ prefill, chains: [['openai/gpt-6', 'anthropic/claude-opus-5-5']] }))
        .expect(runs)
        .toHaveText('Runs openai/gpt-6 on OpenAI key at high effort, then anthropic/claude-opus-5-5.')
        .click(confirm)
        .expectExact(RememberStartRoute.make({ pick: prefill }))
        .emitted(StartRouteEvents.Chose({ route: { model: 'openai/gpt-6', account: 'openai-key', effort: 'high', pickedBy: 'person' } }))
        .resolve(RememberStartRoute, Component.noop)
    }),
  )

  it.effect('what else the picker asks of the page is passed on, never taken as a pick', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartRouteNoDeps, { item: 'x2ct' })
      s.resolve(LoadStartChoices, StartRouteMessage.Loaded({ prefill: noPick, chains: [] }))
      const asked = IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'plugin:ai-accounts.accounts' } })
      s.childEmit(ModelPicker, 'picker-x2ct', asked)
        .emitted(StartRouteEvents.PageAsked({ event: asked }))
        .expect(confirm)
        .toBeDisabled()
    }),
  )
})
