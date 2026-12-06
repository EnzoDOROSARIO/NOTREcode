import { assert, describe, it } from '@effect/vitest'
import { Combobox, ComboboxEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import type { AgentInfo } from '@maocode/agent-loop/contracts'
import { IslandEvents } from '@maocode/web-plugin'
import { SelectField, SelectFieldEvents } from '@maocode/web-plugin/select-field'
import { Effect } from 'effect'
import { AgentsForm, AgentsMessage, AgentsNoDeps, LoadDirectory, LoadUsage, SaveAgent } from '../src/ui/agents.ts'

const { draftOf, fallbackGroups } = AgentsForm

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
  agent('reviewer', {
    name: 'Code reviewer',
    glyph: 'search',
    tone: 2,
    description: 'Names what breaks.',
    reasoningEffort: 'high',
    instructions: 'Rank it.',
    fallbacks: [{ model: 'scripted/fast', enabled: false }],
  }),
  agent('codex', { external: true, available: true, description: 'Codex through `codex exec --json`.' }),
  agent('vibe', { external: true, available: false, description: 'Mistral Vibe through `vibe -p`.' }),
]
const loaded = AgentsMessage.Loaded({
  agents,
  models: [
    { id: 'scripted/default', provider: 'scripted' },
    { id: 'scripted/fast', provider: 'scripted' },
    { id: 'deepseek/flash', provider: 'deepseek' },
  ],
  accounts: [
    { id: 'ds-work', name: 'DeepSeek work', provider: 'deepseek' },
    { id: 'ds-home', name: 'DeepSeek home', provider: 'deepseek' },
  ],
  presets: [{ id: 'careful', name: 'Careful' }],
  now: 1_000_000,
})
const usage = AgentsMessage.UsageLoaded({ handle: 'reviewer', usage: { total: 0, lastUsedAt: null, threads: [] } })
const field = (name: string) => Locator.attr('data-agent-field', name)
const rowButton = (handle: string) => Locator.inside(Locator.attr('data-agent-row', handle), Locator.attr('aria-current'))

describe('the Agents panel', () => {
  it.effect('lists the loop’s own agents with their count, and an edit to a saved one saves the whole draft', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentsNoDeps, {})
      s.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, loaded)
      // Owner round 51: a CLI runtime is a harness, not an agent. The list holds the profiles; the installed harnesses
      // are one row that opens Settings › Harnesses, and one whose CLI is not installed shows nowhere.
      s.expect(Locator.attr('data-agents-count')).toHaveText('2')
      s.expect(Locator.attr('data-agent-row', 'codex')).toBeAbsent()
      s.expect(Locator.attr('data-agent-harnesses', '1')).toHaveText('codex')
      s.click(Locator.attr('data-agent-action', 'harnesses')).emitted(
        IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'plugin:ai-accounts.harnesses' } }),
      )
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
            // A new agent starts on the default agent's model: no agent runs on an invisible default.
            routes: [{ model: 'scripted/default', account: '', enabled: true }],
            reasoningEffort: '',
            preset: '',
            harness: '',
            enabled: true,
          },
          creating: true,
        }),
      ).resolve(SaveAgent, AgentsMessage.Failed({ message: '@docs-writer is already an agent' }))
      s.expect(Locator.attr('data-agents-error')).toHaveText('@docs-writer is already an agent')
    }),
  )

  it.effect('its models are an ordered list of routes: add one, pick who pays, move it up, switch one off, save them all', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentsNoDeps, {})
      s.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, loaded)
      s.click(rowButton('reviewer'))
      s.expectExact(LoadUsage.make({ handle: 'reviewer' })).resolve(LoadUsage, usage)
      const route = (index: number) => Locator.attr('data-agent-route', String(index))
      s.expect(route(0)).toHaveAttribute('data-route-model', 'scripted/default')
      s.expect(route(1)).toHaveAttribute('data-route-enabled', 'false')
      // Add: a model under the account that pays for it; DeepSeek has two accounts, so the row still lets it change.
      s.childEmit(Combobox, 'agent-add-model', ComboboxEvents.Picked({ value: 'ds-work|deepseek/flash', reason: 'item-press' }))
      s.expect(route(2)).toHaveAttribute('data-route-model', 'deepseek/flash')
      s.expect(Locator.attr('data-route-account', '2')).toExist()
      s.expect(Locator.attr('data-route-account', '0')).toBeAbsent()
      s.click(Locator.attr('data-route-up', '2'))
      s.click(Locator.inside(route(2), Locator.attr('data-route-switch')))
      s.expect(route(2)).toHaveAttribute('data-route-enabled', 'true')
      s.click(Locator.attr('data-route-up', '1'))
      s.expect(route(0)).toHaveAttribute('data-route-model', 'deepseek/flash')
      s.click(Locator.attr('data-agent-action', 'save'))
      const draft = {
        ...draftOf(agents[1] ?? agent('x', {})),
        routes: [
          { model: 'deepseek/flash', account: 'ds-work', enabled: true },
          { model: 'scripted/default', account: '', enabled: true },
          { model: 'scripted/fast', account: '', enabled: true },
        ],
      }
      s.expectExact(SaveAgent.make({ draft, creating: false })).resolve(SaveAgent, AgentsMessage.Saved({ handle: 'reviewer', created: false }))
      s.expectExact(LoadDirectory.make({}), LoadUsage.make({ handle: 'reviewer' }))
        .resolve(LoadDirectory, loaded)
        .resolve(LoadUsage, usage)
    }),
  )

  // Owner round 51: "+ Add a fallback" offered six Mistral ids in one flat list. Every model of every enabled account,
  // grouped by the account that pays (in the main picker's provider order), searchable, and the same model under two
  // accounts is two routes: OpenCode Go Mathias first, Alex second.
  it('the fallback menu groups every model by the account that pays for it, searchable, one route per account', () => {
    const models = [
      { id: 'opencode-go/kimi-k3', provider: 'opencode-go' },
      { id: 'opencode-go/glm-5.3', provider: 'opencode-go' },
      { id: 'mistral/mistral-large-latest', provider: 'mistral' },
      { id: 'scripted/default', provider: 'scripted' },
    ]
    const accounts = [
      { id: 'mistral-1', name: 'Mistral 1', provider: 'mistral' },
      { id: 'go-mathias', name: 'OpenCode Go Mathias', provider: 'opencode-go' },
      { id: 'go-alex', name: 'OpenCode Go Alex', provider: 'opencode-go' },
    ]
    const shape = (groups: ReturnType<typeof fallbackGroups>) => groups.map(group => [group.title, group.rows.map(row => row.value)])
    assert.deepStrictEqual(shape(fallbackGroups({ models, accounts, routes: [], query: '' })), [
      ['OpenCode Go Mathias', ['go-mathias|opencode-go/kimi-k3', 'go-mathias|opencode-go/glm-5.3']],
      ['OpenCode Go Alex', ['go-alex|opencode-go/kimi-k3', 'go-alex|opencode-go/glm-5.3']],
      ['Mistral 1', ['mistral-1|mistral/mistral-large-latest']],
      ['scripted', ['|scripted/default']],
    ])
    const routes = [{ model: 'opencode-go/kimi-k3', account: 'go-mathias', enabled: true }]
    assert.deepStrictEqual(shape(fallbackGroups({ models, accounts, routes, query: 'KIMI' })), [['OpenCode Go Alex', ['go-alex|opencode-go/kimi-k3']]])
    assert.deepStrictEqual(shape(fallbackGroups({ models, accounts, routes, query: 'alex glm' })), [['OpenCode Go Alex', ['go-alex|opencode-go/glm-5.3']]])
  })

  // Owner round 51: "Why do we have a default model at all, and why can't I even see it?" The default agent read "The
  // harness default model" while it ran on the installation's model. It shows that model as its own; with none, the
  // editor offers only the picker.
  it.effect('the default agent shows the model it runs on, and an agent with none offers Pick a model', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentsNoDeps, {})
      const unset = agent('bare', { name: 'Bare', model: null })
      s.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, AgentsMessage.Loaded({ ...loaded, agents: [...agents, unset] }))
      s.click(rowButton('default'))
      s.expectExact(LoadUsage.make({ handle: 'default' })).resolve(
        LoadUsage,
        AgentsMessage.UsageLoaded({ handle: 'default', usage: { total: 0, lastUsedAt: null, threads: [] } }),
      )
      s.expect(Locator.attr('data-agent-route', '0')).toHaveAttribute('data-route-model', 'scripted/default')
      s.expect(Locator.text('The harness default model')).toBeAbsent()
      s.click(rowButton('bare'))
      s.expectExact(LoadUsage.make({ handle: 'bare' })).resolve(
        LoadUsage,
        AgentsMessage.UsageLoaded({ handle: 'bare', usage: { total: 0, lastUsedAt: null, threads: [] } }),
      )
      s.expect(Locator.attr('data-agent-route', '0')).toBeAbsent()
      s.expect(Locator.attr('data-agent-action', 'add-model')).toHaveText('Pick a model')
      s.expect(Locator.attr('data-agent-line', 'bare')).toHaveText('Pick a model')
    }),
  )

  it.effect('a profile picks the harness that runs it: maocode, or an installed CLI', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentsNoDeps, {})
      s.expectExact(LoadDirectory.make({})).resolve(LoadDirectory, loaded)
      s.click(rowButton('reviewer'))
      s.expectExact(LoadUsage.make({ handle: 'reviewer' })).resolve(LoadUsage, usage)
      s.childEmit(SelectField, 'agent-harness', SelectFieldEvents.Changed({ value: 'codex' }))
      s.click(Locator.attr('data-agent-action', 'save'))
      s.expectExact(SaveAgent.make({ draft: { ...draftOf(agents[1] ?? agent('x', {})), harness: 'codex' }, creating: false })).resolve(
        SaveAgent,
        AgentsMessage.Saved({ handle: 'reviewer', created: false }),
      )
      s.expectExact(LoadDirectory.make({}), LoadUsage.make({ handle: 'reviewer' }))
        .resolve(LoadDirectory, loaded)
        .resolve(LoadUsage, usage)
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
