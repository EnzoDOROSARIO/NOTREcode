import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type AgentInfo, agentRun, agentsGet } from '@notrecode/agent-loop'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import type { AccountChoice } from '@notrecode/runtime-contracts/account-choice'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Option, Ref, Schema } from 'effect'
import { scratch, session } from './harness.ts'

const pinned = (id: string, account: AccountChoice, harness = 'claude-code'): AgentInfo => ({
  id,
  description: 'Runs as the accounts it names.',
  harness,
  model: null,
  account,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit',
  maxSteps: null,
  isDefault: false,
})

const agents = [
  pinned('one-account', { ids: ['work'], rest: 'stop' }),
  pinned('two-accounts', { ids: ['work', 'spare'], rest: 'stop' }),
  pinned('codex-account', 'cx-work', 'codex'),
]

type Request = typeof agentExternalAccount.input.Type

/** Records what each turn asks the account plugin for, and leases the account it required, else `ambient`. */
const accountsAsked = (asked: Ref.Ref<ReadonlyArray<Pick<Request, 'requiredAccount' | 'accounts'>>>) =>
  definePlugin({
    id: 'fixture-agent-accounts',
    version: '1.0.0',
    operations: [agentExternalAccount],
    setup: Effect.succeed([
      contribute(agentsGet).around({
        name: 'pinned',
        band: 'policy',
        wrap: next => input => {
          const found = agents.find(agent => agent.id === input.id)
          return found === undefined ? next(input) : Effect.succeed(found)
        },
      }),
      contribute(agentExternalAccount).impl({
        name: 'lease',
        run: ({ requiredAccount, accounts }) =>
          Ref.update(asked, all => [
            ...all,
            { ...(requiredAccount === undefined ? {} : { requiredAccount }), ...(accounts === undefined ? {} : { accounts }) },
          ]).pipe(Effect.as({ account: requiredAccount ?? accounts?.ids[0] ?? 'ambient', environment: {} })),
      }),
    ]),
  })

const configSet = defineOperation({
  id: 'config.set',
  kind: 'mutation',
  description: 'Keeps a setting of one thread.',
  input: Schema.Struct({ key: Schema.String, value: Schema.Json, scope: Schema.String, thread: Schema.String }),
  output: Schema.Null,
})

/** The settings of each thread, kept in memory: what the config plugin does for `agent-loop.modelRoute`. */
const threadSettings = () => {
  const kept = new Map<string, Schema.Json>()
  return definePlugin({
    id: 'fixture-thread-settings',
    version: '1.0.0',
    operations: [configResolve, configSet],
    setup: Effect.succeed([
      contribute(configSet).impl({
        name: 'memory',
        run: input =>
          Effect.sync(() => {
            kept.set(`${input.thread} ${input.key}`, input.value)
            return null
          }),
      }),
      contribute(configResolve).impl({
        name: 'thread-settings',
        overrides: ['runtime/live'],
        run: (input, previous) => {
          const value = kept.get(`${input.threadId ?? ''} ${input.key}`)
          if (value !== undefined) return Effect.succeed({ key: input.key, value, source: 'thread' as const, apply: 'live' as const, threadScoped: true })
          return Option.match(previous, {
            onNone: () => Effect.succeed({ key: input.key, value: null, source: 'default' as const, apply: 'live' as const, threadScoped: false }),
            onSome: next => next(input),
          })
        },
      }),
    ]),
  })
}

describe('a CLI turn that carries an agent', () => {
  it.live(
    'runs as the accounts the agent is set to use, an account named for the turn first, another CLI’s account never',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const asked = yield* Ref.make<ReadonlyArray<Pick<Request, 'requiredAccount' | 'accounts'>>>([])
        yield* session(
          { ...dirs, mode: 'claude', plugins: [accountsAsked(asked)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const askedBy = (run: Pick<typeof agentRun.input.Type, 'profile' | 'route'>) =>
              Effect.gen(function* () {
                yield* Ref.set(asked, [])
                const thread = yield* kernel.invoke(threadsCreate, { title: 'pinned' })
                yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'go' }] })
                const turn = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true, ...run })
                assert.strictEqual(turn.state, 'completed')

                return (yield* Ref.get(asked))[0]
              })
            assert.deepStrictEqual(yield* askedBy({ profile: 'one-account' }), { requiredAccount: 'work' })
            assert.deepStrictEqual(yield* askedBy({ profile: 'two-accounts' }), { accounts: { ids: ['work', 'spare'], rest: 'stop' } })
            assert.deepStrictEqual(yield* askedBy({ profile: 'codex-account' }), {})
            const model = 'claude-code/claude-opus-5-5'
            // A model picked with no account of its own is no reason to leave the agent's.
            assert.deepStrictEqual(yield* askedBy({ profile: 'one-account', route: { model, account: null, effort: null } }), { requiredAccount: 'work' })
            assert.deepStrictEqual(yield* askedBy({ profile: 'one-account', route: { model, account: 'spare', effort: null } }), {
              requiredAccount: 'spare',
            })
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Five fake CLI starts, plus the first boot of a worker.
    30_000,
  )

  it.live(
    'an account a call named holds for that turn only; one a person picked holds for every later turn',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const asked = yield* Ref.make<ReadonlyArray<Pick<Request, 'requiredAccount' | 'accounts'>>>([])
        yield* session(
          { ...dirs, mode: 'claude', plugins: [threadSettings(), accountsAsked(asked)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const model = 'claude-code/claude-opus-5-5'
            const spare = { model, account: 'spare', effort: null } as const
            const turnOf = (thread: string, route?: typeof agentRun.input.Type.route) =>
              Effect.gen(function* () {
                yield* Ref.set(asked, [])
                yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'go' }] })
                const turn = yield* kernel.invoke(agentRun, { threadId: thread, wait: true, ...(route === undefined ? {} : { route }) })
                assert.strictEqual(turn.state, 'completed')

                return (yield* Ref.get(asked))[0]
              })
            const keeping = (route: Schema.Json) =>
              Effect.gen(function* () {
                const thread = yield* kernel.invoke(threadsCreate, { title: 'route' })
                yield* kernel.invoke(configSet, { key: 'agent-loop.modelRoute', value: route, scope: 'thread', thread: thread.id })

                return thread.id
              })
            const named = yield* kernel.invoke(threadsCreate, { title: 'named' })
            assert.deepStrictEqual(yield* turnOf(named.id, spare), { requiredAccount: 'spare' })
            assert.deepStrictEqual(yield* turnOf(named.id), {}, 'the next turn follows the account chosen for the thread, then the priorities')

            const remembered = yield* keeping(spare)
            assert.deepStrictEqual(yield* turnOf(remembered), {}, 'an account kept from before, picked by nobody')
            assert.deepStrictEqual(yield* turnOf(remembered, spare), {}, 'a composer sends the kept route back with every turn')

            const person = yield* keeping({ ...spare, pickedBy: 'person' })
            assert.deepStrictEqual(yield* turnOf(person), { requiredAccount: 'spare' })
            assert.deepStrictEqual(yield* turnOf(person, spare), { requiredAccount: 'spare' })
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Six fake CLI starts, plus the first boot of a worker.
    40_000,
  )

  it.live(
    'asks to stay on the account whose cache its last turn wrote, also when its thread keeps an account nobody picked',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const asked = yield* Ref.make<ReadonlyArray<Pick<Request, 'requiredAccount' | 'warmAccount'>>>([])
        const leases = definePlugin({
          id: 'fixture-warm-account',
          version: '1.0.0',
          operations: [agentExternalAccount],
          setup: Effect.succeed([
            contribute(agentExternalAccount).impl({
              name: 'lease',
              run: ({ requiredAccount, warmAccount }) =>
                Ref.update(asked, all => [
                  ...all,
                  { ...(requiredAccount === undefined ? {} : { requiredAccount }), ...(warmAccount === undefined ? {} : { warmAccount }) },
                ]).pipe(Effect.as({ account: 'spare', environment: {} })),
            }),
          ]),
        })
        yield* session(
          { ...dirs, mode: 'claude', plugins: [threadSettings(), leases] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const kept = { model: 'claude-code/claude-sonnet-4-5', account: 'spare', effort: null }
            for (const route of [null, kept]) {
              yield* Ref.set(asked, [])
              const thread = yield* kernel.invoke(threadsCreate, { title: 'warm' })
              if (route !== null) yield* kernel.invoke(configSet, { key: 'agent-loop.modelRoute', value: route, scope: 'thread', thread: thread.id })
              for (const text of ['cache-call:2/0/40000', 'cache-call:2/40000/500']) {
                yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
                const turn = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
                assert.strictEqual(turn.state, 'completed')
              }
              assert.deepStrictEqual(yield* Ref.get(asked), [{}, { warmAccount: 'spare' }], route === null ? 'no route' : 'an account nobody picked')
            }
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Four fake CLI starts, plus the first boot of a worker.
    30_000,
  )
})
