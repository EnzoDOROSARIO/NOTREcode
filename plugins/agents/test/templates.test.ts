import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentsList } from '@maocode/agent-loop/contracts'
import { type AgentTemplate, agentsSave, agentsTemplates } from '@maocode/agents/contracts'
import { Kernel } from '@maocode/kernel'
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
              ['designer', 'ui-reviewer', 'planner', 'executor', 'cheap-executor', 'reconciler', 'reviewer', 'researcher', 'qa-tester', 'lead'],
            )
            const models = (id: string) => byId.get(id)?.routes.map(route => route.model) ?? []
            assert.strictEqual(models('executor')[0], 'opencode-go-alex/deepseek-v4.1-flash')
            assert.strictEqual(models('reconciler')[0], 'codex-emialex/gpt-6.1-terra')
            assert.strictEqual(models('designer')[0], 'claude_work_51c00034cc344e32b40449e27f2be4d9/claude-opus-5-5')
            // Luna is the last resort: Flash on every account that serves it comes first.
            assert.deepStrictEqual(models('cheap-executor').at(-1), 'codex-alex2/gpt-6-luna')
            assert.isTrue(
              models('cheap-executor')
                .slice(0, -1)
                .every(model => model?.endsWith('/deepseek-v4.1-flash')),
            )
            // The planner prefers Opus, then Sol, then Terra.
            assert.deepStrictEqual(models('planner').slice(-3), ['codex-emialex/gpt-6.2-sol', 'codex-alex2/gpt-6.2-sol', 'codex-emialex/gpt-6.1-terra'])
            assert.strictEqual(byId.get('qa-tester')?.preset, 'qa-tester')
            for (const entry of listed) {
              assert.isAbove(entry.routes.length, 0, `${entry.id} has routes`)
              assert.isTrue(entry.preset !== null || entry.id === 'lead', `${entry.id} names a preset; only the lead runs unrestricted`)
              // A scratch install has none of these accounts: every route says why, and nothing is ready.
              assert.isFalse(entry.ready, `${entry.id} is not ready without its accounts`)
              for (const route of entry.routes) assert.match(route.reason, /mao accounts add/u, `${entry.id}: the reason names the next step`)
            }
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

            const stranded = yield* Effect.flip(kernel.invoke(agentsSave, { agent: { handle: 'stranded' }, create: true, from: 'stranded' }))
            assert.strictEqual(stranded._tag, 'AgentTemplateFailure')
            assert.include(stranded.hint, 'mao accounts add')
            assert.include(stranded.hint, 'slots.luna')
            const unknown = yield* Effect.flip(kernel.invoke(agentsSave, { agent: { handle: 'x' }, create: true, from: 'nope' }))
            assert.strictEqual(unknown._tag, 'AgentTemplateFailure')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
