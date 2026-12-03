import { describe, it } from '@effect/vitest'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import type { AgentInfo } from '@maocode/agent-loop/contracts'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { AgentsMessage, AgentsNoDeps, draftOf, LoadDirectory, LoadUsage, SaveAgent } from '../src/ui/agents.ts'

const agent = (id: string, fields: Partial<AgentInfo>): AgentInfo => ({
  id,
  description: '',
  model: 'scripted/default',
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 20,
  isDefault: false,
  ...fields,
})

const agents = [
  agent('default', { name: 'maocode', description: 'The default coding agent.', isDefault: true }),
  agent('reviewer', { name: 'Code reviewer', glyph: 'search', tone: 2, description: 'Names what breaks.', reasoningEffort: 'high', instructions: 'Rank it.' }),
  agent('codex', { external: true }),
]
const loaded = AgentsMessage.Loaded({ agents, models: ['scripted/default'], presets: [{ id: 'careful', name: 'Careful' }], now: 1_000_000 })
const usage = AgentsMessage.UsageLoaded({ handle: 'reviewer', usage: { total: 0, lastUsedAt: null, threads: [] } })
const field = (name: string) => Locator.attr('data-agent-field', name)
const rowButton = (handle: string) => Locator.inside(Locator.attr('data-agent-row', handle), Locator.attr('aria-current'))

describe('the Agents panel', () => {
  it.effect('lists the loop’s own agents with their count, and an edit to a saved one saves the whole draft', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentsNoDeps, {})
      s.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, loaded)
      s.expect(Locator.attr('data-agents-count')).toHaveText('2')
      s.expect(Locator.attr('data-agent-row', 'codex')).toBeAbsent()
      s.expect(Locator.attr('data-agent-line', 'reviewer')).toHaveText('scripted/default · high · Names what breaks.')
      s.click(rowButton('reviewer'))
      s.expectExact(LoadUsage.make({ handle: 'reviewer' })).resolve(LoadUsage, usage)
      s.expect(Locator.attr('data-agent-facts')).toHaveText('@reviewer · 0 threads')
      // The handle is the identity mentions point at: shown, never editable.
      s.expect(field('handle')).toHaveAttribute('readonly', '')
      s.expect(Locator.attr('data-agent-locked')).toExist()
      s.expect(Locator.attr('data-agent-counter', 'agent-name')).toHaveText('13/60')
      s.expect(Locator.attr('data-agent-save-bar')).toBeAbsent()
      s.type(field('name'), 'Reviewer')
      s.expect(Locator.attr('data-agent-counter', 'agent-name')).toHaveText('8/60')
      s.type(field('instructions'), 'Rank what breaks.')
      s.expect(Locator.attr('data-agent-counter', 'agent-instructions')).toHaveText('17/8,000')
      s.click(Locator.attr('data-agent-glyph-choice', 'bolt'))
      s.expect(Locator.attr('data-agent-save-bar')).toExist()
      const draft = { ...draftOf(agents[1] ?? agent('x', {})), name: 'Reviewer', instructions: 'Rank what breaks.', glyph: 'bolt' as const }
      s.click(Locator.attr('data-agent-action', 'save'))
      s.expectExact(SaveAgent.make({ draft, creating: false })).resolve(SaveAgent, AgentsMessage.Saved({ handle: 'reviewer', created: false }))
      s.expectExact(LoadDirectory.make({}), LoadUsage.make({ handle: 'reviewer' }))
        .resolve(LoadDirectory, loaded)
        .resolve(LoadUsage, usage)
      s.expect(Locator.attr('data-agents-notice')).toHaveText('Saved. Threads started from now on run with it.')
    }),
  )

  it.effect('a new agent takes its handle from its name and saves with create, refusing an empty name first', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentsNoDeps, {})
      s.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, loaded)
      s.click(Locator.attr('data-agent-action', 'new'))
      s.expect(field('handle')).toHaveAttribute('readonly', false)
      s.click(Locator.attr('data-agent-action', 'save'))
      s.expect(Locator.attr('data-agent-problem', 'name')).toExist()
      s.type(field('name'), 'Docs Writer')
      s.expect(Locator.attr('data-agent-facts')).toHaveText('@docs-writer · not saved yet')
      s.click(Locator.attr('data-agent-action', 'save'))
      s.expectExact(
        SaveAgent.make({
          draft: {
            handle: '',
            name: 'Docs Writer',
            glyph: '',
            tone: null,
            description: '',
            instructions: '',
            model: '',
            reasoningEffort: '',
            preset: '',
            enabled: true,
          },
          creating: true,
        }),
      ).resolve(SaveAgent, AgentsMessage.Failed({ message: '@docs-writer is already an agent' }))
      s.expect(Locator.attr('data-agents-error')).toHaveText('@docs-writer is already an agent')
    }),
  )

  it.effect('Start thread asks the page for a new thread that runs the agent', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentsNoDeps, {})
      s.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, loaded)
      s.click(rowButton('reviewer'))
      s.expectExact(LoadUsage.make({ handle: 'reviewer' })).resolve(LoadUsage, usage)
      s.click(Locator.attr('data-agent-action', 'start')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: '', agent: 'reviewer' } }))
    }),
  )

  it.effect('two panels keep their own selection and edits', () =>
    Effect.gen(function* () {
      const one = yield* HtmlScene.make(AgentsNoDeps, {})
      const two = yield* HtmlScene.make(AgentsNoDeps, {})
      one.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, loaded)
      two.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, loaded)
      one.click(rowButton('reviewer'))
      one.expectExact(LoadUsage.make({ handle: 'reviewer' })).resolve(LoadUsage, usage)
      one.type(field('name'), 'Changed')
      one.expect(Locator.attr('data-agent-save-bar')).toExist()
      two.expect(Locator.attr('data-agents-welcome')).toExist()
      two.expect(Locator.attr('data-agent-row', 'reviewer')).toHaveAttribute('data-selected', 'false')
    }),
  )
})
