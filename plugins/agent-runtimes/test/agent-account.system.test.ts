import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type AgentInfo, agentRun, agentsGet } from '@notrecode/agent-loop'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import type { AccountChoice } from '@notrecode/runtime-contracts/account-choice'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Ref } from 'effect'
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

  it.live('asks to stay on the account whose cache its last turn wrote', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const asked = yield* Ref.make<ReadonlyArray<string | undefined>>([])
      const leases = definePlugin({
        id: 'fixture-warm-account',
        version: '1.0.0',
        operations: [agentExternalAccount],
        setup: Effect.succeed([
          contribute(agentExternalAccount).impl({
            name: 'lease',
            run: input => Ref.update(asked, all => [...all, input.warmAccount]).pipe(Effect.as({ account: 'spare', environment: {} })),
          }),
        ]),
      })
      yield* session(
        { ...dirs, mode: 'claude', plugins: [leases] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'warm' })
          for (const text of ['cache-call:2/0/40000', 'cache-call:2/40000/500']) {
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
            const turn = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
            assert.strictEqual(turn.state, 'completed')
          }
          assert.deepStrictEqual(yield* Ref.get(asked), [undefined, 'spare'])
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
