import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentsList } from '@notrecode/agent-loop/contracts'
import { accountsAdd } from '@notrecode/ai-accounts/contracts'
import { type AgentTemplate, agentsSave, agentsTemplates } from '@notrecode/agents/contracts'
import { Kernel } from '@notrecode/kernel'
import { ModelCatalog } from '@notrecode/models'
import { Effect } from 'effect'
import { scratch, session } from './harness.ts'

const template = (fields: Partial<AgentTemplate> & Pick<AgentTemplate, 'id' | 'routes'>): AgentTemplate => ({
  name: fields.id,
  glyph: 'wrench',
  description: `${fields.id} template`,
  instructions: `Role ${fields.id}.`,
  preset: 'executor',
  reasoningEffort: 'high',
  ...fields,
})

describe('agent templates', () => {
  it.live(
    'ship the lead’s roles, each with a preferred route list and a restricted preset, never one hardcoded model',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, turns: [] },
          Effect.gen(function* () {
            const listed = yield* (yield* Kernel).invoke(agentsTemplates, {})
            const byId = new Map(listed.map(entry => [entry.id, entry]))
            assert.deepStrictEqual(
              listed.map(entry => entry.id),
              ['designer', 'ui-reviewer', 'planner', 'executor', 'cheap-executor', 'reconciler', 'reviewer', 'researcher', 'qa-tester', 'drawer', 'lead'],
            )
            const models = (id: string) => byId.get(id)?.routes.map(route => route.model) ?? []
            const routes = (id: string) => byId.get(id)?.routes.map(route => `${route.model ?? ''} @ ${route.account ?? 'default'}`) ?? []
            // A route names the model as `models.list` does (`<provider>/<model>`) and the account that pays apart from it:
            // a DSH route (`<account>/<model>`) names no provider, so `models.list` never offers it and it is never ready.
            for (const entry of byId.values())
              for (const route of entry.routes) {
                const provider = route.model?.split('/')[0] ?? ''
                assert.isTrue(route.model === null || ModelCatalog.knownProviderIds.has(provider), `${entry.id}: ${route.model} names a provider`)
              }
            // The role evals (plans/work/agent-profiles-and-evals.md §12): an executor told "failing test first" wrote a test
            // and looked for jj on a copy change, at four times the cheap executor's tokens; a planner asked mid-plan instead
            // of writing its open questions, and a Sol plan named tests without what they call and expect.
            const brief = (id: string) => byId.get(id)?.instructions ?? ''
            assert.include(brief('executor'), 'touch only what it names')
            assert.include(brief('executor'), 'when the change has behaviour a test can pin')
            assert.include(brief('executor'), 'in a jj repository')
            assert.include(brief('planner'), 'what it calls and what it expects')
            assert.include(brief('planner'), 'written in the plan, not asked')
            assert.strictEqual(routes('executor')[0], 'opencode-go/deepseek-v4.1-flash @ opencode-go-alex')
            assert.strictEqual(routes('reconciler')[0], 'openai/gpt-6.1-terra @ codex-emialex')
            assert.strictEqual(routes('designer')[0], 'anthropic/claude-opus-5-5 @ claude-work')
            assert.strictEqual(byId.get('drawer')?.preset, 'drawer', 'the drawer template runs the drawer preset')
            assert.strictEqual(byId.get('drawer')?.glyph, 'ruler')
            assert.deepStrictEqual(routes('drawer')[0], 'openai/gpt-6.1-terra @ codex-emialex')
            // Luna is the last resort: Flash on every account that serves it comes first.
            assert.deepStrictEqual(routes('cheap-executor').at(-1), 'openai/gpt-6-luna @ codex-alex2')
            assert.isTrue(
              models('cheap-executor')
                .slice(0, -1)
                .every(model => model === 'opencode-go/deepseek-v4.1-flash'),
            )
            // The planner prefers Opus, then Sol (6.2 when no catalog says otherwise), then Terra.
            assert.deepStrictEqual(routes('planner').slice(-3), [
              'openai/gpt-6.2-sol @ codex-emialex',
              'openai/gpt-6.2-sol @ codex-alex2',
              'openai/gpt-6.1-terra @ codex-emialex',
            ])
            assert.strictEqual(byId.get('qa-tester')?.preset, 'qa-tester')
            for (const entry of listed) {
              assert.isAbove(entry.routes.length, 0, `${entry.id} has routes`)
              assert.isTrue(entry.preset !== null || entry.id === 'lead', `${entry.id} names a preset; only the lead runs unrestricted`)
              // A scratch install has none of these accounts: every route says why, and nothing is ready.
              assert.isFalse(entry.ready, `${entry.id} is not ready without its accounts`)
              for (const route of entry.routes) assert.match(route.reason, /notre accounts add/u, `${entry.id}: the reason names the next step`)
            }
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'takes each account’s Sol from what its CLI lists, and 6.2 where the catalog says nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // An older Codex CLI is offered 6.1 Sol, not 6.2: the binary does not exist, so the catalog is these ids.
        const cli = { codex: { binary: '/nonexistent/codex', models: ['gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna'] } }
        yield* session(
          { home: dirs.home, turns: [], accounts: { profilesRoot: `${dirs.home}-profiles`, cli, probeOnSelect: false } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(accountsAdd, { id: 'codex-alex2', kind: 'codex', displayName: 'Codex Alex2' })
            const planner = (yield* kernel.invoke(agentsTemplates, {})).find(entry => entry.id === 'planner')
            const sol = planner?.routes.filter(route => route.model?.includes('-sol')).map(route => `${route.model} @ ${route.account}`)
            // codex-emialex is not set up here, so nothing lists its models: it keeps the default.
            assert.deepStrictEqual(sol, ['openai/gpt-6.2-sol @ codex-emialex', 'openai/gpt-6.1-sol @ codex-alex2'])
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'skips routes this install cannot call, fills a slot from config, and creates an agent from the first route left',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const templates = [
          template({ id: 'builder', routes: [{ model: 'nowhere/flash' }, { model: 'scripted/default' }, { slot: 'sol' }] }),
          template({ id: 'stranded', routes: [{ model: 'nowhere/flash' }, { slot: 'luna' }] }),
          template({ id: 'paid', routes: [{ model: 'scripted/default', account: 'nobody' }, { model: 'scripted/fast' }] }),
        ]
        yield* session(
          { home: dirs.home, turns: [], agents: { templates, slots: { sol: { model: 'scripted/fast' } } } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const listed = yield* kernel.invoke(agentsTemplates, {})
            const builder = listed.find(entry => entry.id === 'builder')
            assert.deepStrictEqual(
              builder?.routes.map(route => [route.model, route.slot, route.state]),
              [
                ['nowhere/flash', null, 'missing'],
                ['scripted/default', null, 'ready'],
                ['scripted/fast', 'sol', 'ready'],
              ],
            )
            assert.isTrue(builder?.ready)

            const saved = yield* kernel.invoke(agentsSave, { agent: { handle: 'builder' }, create: true, from: 'builder' })
            assert.isTrue(saved.created)
            const agent = (yield* kernel.invoke(agentsList, {})).find(entry => entry.id === 'builder')
            assert.deepInclude(agent, { model: 'scripted/default', fallbacks: [{ model: 'scripted/fast' }], preset: 'executor', reasoningEffort: 'high' })
            assert.include(agent?.systemPrompt ?? '', 'Role builder.')

            // A field the person names wins over the template's.
            yield* kernel.invoke(agentsSave, { agent: { handle: 'mine', name: 'Mine', reasoningEffort: 'low' }, create: true, from: 'builder' })
            assert.deepInclude(
              (yield* kernel.invoke(agentsList, {})).find(entry => entry.id === 'mine'),
              { name: 'Mine', reasoningEffort: 'low' },
            )

            // A route's account is the one that pays: creating the agent sets the model and that account, and a fallback
            // keeps its own (none here: the default account).
            yield* kernel.invoke(agentsSave, { agent: { handle: 'paid' }, create: true, from: 'paid' })
            assert.deepInclude(
              (yield* kernel.invoke(agentsList, {})).find(entry => entry.id === 'paid'),
              { model: 'scripted/default', account: 'nobody', fallbacks: [{ model: 'scripted/fast' }] },
            )
            const stranded = yield* Effect.flip(kernel.invoke(agentsSave, { agent: { handle: 'stranded' }, create: true, from: 'stranded' }))
            assert.strictEqual(stranded._tag, 'AgentTemplateFailure')
            assert.include(stranded.hint, 'notre accounts add')
            assert.include(stranded.hint, 'slots.luna')
            const unknown = yield* Effect.flip(kernel.invoke(agentsSave, { agent: { handle: 'x' }, create: true, from: 'nope' }))
            assert.strictEqual(unknown._tag, 'AgentTemplateFailure')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
