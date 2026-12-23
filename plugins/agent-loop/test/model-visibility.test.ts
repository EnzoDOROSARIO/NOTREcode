import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@notrecode/config/contracts'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { scriptedModels } from '@notrecode/models'
import type { AccountSet } from '@notrecode/runtime-contracts/account-choice'
import { messagesList, messagesSend, ModelChanges, threadsCreate, threadsModel } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const ask = (thread: string, model?: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'say one word' }] })
    const run = yield* kernel.invoke(agentRun, model === undefined ? { threadId: thread, wait: true } : { threadId: thread, wait: true, model })

    assert.deepInclude(run, { started: true, state: 'completed' })
    return run.runId
  })

describe('the model a thread runs on', () => {
  it.live(
    'records the first model, a pick and an effort change as old → new with who chose it, and threads.model lists them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            agentLoop: { defaultModel: 'scripted/default' },
            turns: [{ text: ['one'] }, { text: ['two'] }, { text: ['three'] }, { text: ['four'] }, { text: ['five'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = (yield* kernel.invoke(threadsCreate, { title: 'models' })).id
            const first = yield* ask(thread)
            yield* ask(thread)
            const picked = yield* ask(thread, 'scripted/fast')
            yield* kernel.invoke(configSet, { key: 'agent-loop.reasoningEffort', value: 'high', scope: 'thread', thread })
            yield* ask(thread, 'scripted/fast')

            const report = yield* kernel.invoke(threadsModel, { thread })
            assert.deepStrictEqual(report.current, { model: 'scripted/fast', provider: 'scripted', effort: 'high' })
            assert.deepStrictEqual(
              report.changes.map(change => [change.reason, change.from?.model ?? null, change.from?.effort ?? null, change.to.model, change.to.effort]),
              [
                ['initial', null, null, 'scripted/default', null],
                ['selected', 'scripted/default', null, 'scripted/fast', null],
                ['effort', 'scripted/fast', null, 'scripted/fast', 'high'],
              ],
              'a turn on the same model and effort records nothing',
            )
            assert.strictEqual(report.changes[0]?.runId, first)
            // The first answer's receipt (owner round 37): the machine that made the call and the account that paid.
            assert.isAbove(report.changes[0]?.via?.machine.length ?? 0, 0, 'the first answer names the machine that handled it')
            assert.isNull(report.changes[0]?.via?.account, 'the scripted provider has no account')
            assert.isUndefined(report.changes[1]?.via, 'only the first answer carries the receipt')
            assert.strictEqual(report.changes[1]?.runId, picked)
            assert.isNotNull(report.changes[1]?.by, 'a pick names who made it')
            assert.isTrue((report.changes[1]?.seq ?? 0) > (report.changes[0]?.seq ?? 0))
            assert.strictEqual(report.origin, 'own')
            assert.isNull(report.parent)
            // The newest answer alone, as a page of a long thread loads it, still names the model it carries no change for.
            yield* ask(thread, 'scripted/fast')
            const newest = (yield* kernel.invoke(messagesList, { thread, order: 'desc', limit: 1 })).messages
            assert.deepStrictEqual(ModelChanges.currentOf(newest), report.current)
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile and runs four scripted turns.
    15_000,
  )

  it.live(
    'a fallback chain answering on another model records a failover with the reason, and the way back once the model answers again',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            agentLoop: { defaultModel: 'primary/m' },
            turns: [],
            models: {
              providers: [
                scriptedModels({ provider: 'primary', models: ['m'], turns: [{ fail: 'rate-limited' }, { text: ['primary is back'] }] }),
                scriptedModels({ provider: 'backup', models: ['m'], turns: [{ text: ['from backup'] }] }),
              ],
              settings: { fallbacks: [['primary/m', 'backup/m']], retry: { retries: 0 } },
            },
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = (yield* kernel.invoke(threadsCreate, { title: 'failover' })).id
            yield* ask(thread)
            // Owner 2026-12-15: a fallback hop answers this turn only; the thread keeps the route it was started on.
            const route = yield* kernel.invoke(configResolve, { key: 'agent-loop.modelRoute', threadId: thread })
            assert.deepStrictEqual(route.value, { model: 'primary/m', account: null, effort: null }, 'a fallback hop never changes the thread route')
            yield* ask(thread)
            const report = yield* kernel.invoke(threadsModel, { thread })
            assert.deepStrictEqual(
              report.changes.map(change => [change.reason, change.from?.model ?? null, change.to.model, change.to.provider, change.detail, change.by]),
              [
                ['failover', 'primary/m', 'backup/m', 'backup', 'primary/m failed: rate-limited', null],
                ['restored', 'backup/m', 'primary/m', 'primary', null, null],
              ],
            )
            assert.strictEqual(report.current?.model, 'primary/m')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile and runs two scripted turns, one of them through the fallback chain.
    15_000,
  )

  it.live(
    "an agent's own fallbacks route its turn in order, skipping the ones switched off, with no models.fallbacks chain",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            agentLoop: {
              agents: [
                {
                  id: 'routed',
                  model: 'primary/m',
                  fallbacks: [{ model: 'off/m', enabled: false }, { model: 'backup/m' }],
                },
              ],
            },
            turns: [],
            models: {
              providers: [
                scriptedModels({ provider: 'primary', models: ['m'], turns: [{ fail: 'rate-limited' }] }),
                scriptedModels({ provider: 'off', models: ['m'], turns: [{ text: ['switched off, never asked'] }] }),
                scriptedModels({ provider: 'backup', models: ['m'], turns: [{ text: ['from the second route'] }] }),
              ],
              settings: { retry: { retries: 0 } },
            },
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = (yield* kernel.invoke(threadsCreate, { title: 'routes' })).id
            yield* kernel.invoke(configSet, { key: 'agent-loop.agent', value: 'routed', scope: 'thread', thread })
            yield* ask(thread)
            const report = yield* kernel.invoke(threadsModel, { thread })
            assert.deepStrictEqual(report.current?.model, 'backup/m')
            const answers = (yield* kernel.invoke(messagesList, { thread })).messages.flatMap(message =>
              message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])),
            )
            assert.include(answers, 'from the second route')
            assert.notInclude(answers, 'switched off, never asked')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile and runs one scripted turn through the agent's routes.
    15_000,
  )

  // The owner's executor, as his config holds it (read, never written): one model paid by one account, then the same
  // model paid by the other. The same need as one route: that account first, then any other.
  const executor = { id: 'executor', model: 'go/flash', account: 'go_mathias', fallbacks: [{ model: 'go/flash', account: 'go_mine' }] }
  const firstThenAny = { id: 'executor', model: 'go/flash', account: { ids: ['go_mathias'], rest: 'any' } } satisfies {
    readonly id: string
    readonly model: string
    readonly account: AccountSet
  }
  for (const [shape, agent] of [
    ['its config as written', executor],
    ['one route, mathias first then any', firstThenAny],
  ] as const)
    it.live(
      `the owner's executor (${shape}): a spent first account hands the turn to the other account on the same model`,
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          const seen: Array<string> = []
          yield* session(
            {
              home: dirs.home,
              workspace: dirs.workspace,
              config: true,
              agentLoop: { agents: [agent] },
              turns: [],
              models: {
                providers: [
                  scriptedModels({
                    provider: 'go',
                    models: ['flash'],
                    repeat: true,
                    turns: [
                      request => {
                        seen.push(request.account ?? 'none')
                        return request.account === 'go_mathias' ? { fail: 'quota' } : { text: [`paid by ${request.account ?? 'none'}`] }
                      },
                    ],
                  }),
                ],
                settings: {
                  retry: { retries: 0 },
                  accounts: ['go_mathias', 'go_mine'].map(id => ({ id, provider: 'go', apiKey: 'secret:GO_KEY' })),
                },
              },
            },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const thread = (yield* kernel.invoke(threadsCreate, { title: 'executor' })).id
              yield* kernel.invoke(configSet, { key: 'agent-loop.agent', value: 'executor', scope: 'thread', thread })
              yield* ask(thread)
              const answers = (yield* kernel.invoke(messagesList, { thread })).messages.flatMap(message =>
                message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])),
              )
              assert.include(answers, 'paid by go_mine')
              assert.deepStrictEqual(seen, ['go_mathias', 'go_mine'])
            }),
          )
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      // Boots the local runtime profile and runs one scripted turn through two accounts.
      15_000,
    )
})
