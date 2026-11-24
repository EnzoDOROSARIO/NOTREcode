import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount, agentExternalAccountFailed } from '@maocode/agent-runtimes'
import type { KernelShape } from '@maocode/kernel'
import { Effect, FileSystem, Tracer } from 'effect'
import { TestClock } from 'effect/testing'
import { NodeServices } from '@effect/platform-node'
import {
  accountsAdd,
  accountsDisable,
  accountsEnable,
  accountsList,
  accountsLogin,
  accountsMarkRefused,
  accountsRemove,
  accountsSelect,
  accountsStatus,
} from '../src/contracts.ts'
import { accountsKernel, recordingTracer, sentinel, withEnv } from './harness.ts'

const minute = 60_000

describe('accounts.add', () => {
  it.effect('a subscription account gets its own 0700 profile directory under the profiles root', () =>
    Effect.gen(function* () {
      const { kernel, profilesRoot } = yield* accountsKernel()
      const first = yield* kernel.invoke(accountsAdd, { kind: 'claude', displayName: 'Claude Max (work)' })
      const second = yield* kernel.invoke(accountsAdd, { kind: 'claude' })
      assert.strictEqual(first.id, 'claude-1')
      assert.strictEqual(second.id, 'claude-2')
      assert.strictEqual(first.profileDir, `${profilesRoot}/claude/claude-1`)
      assert.notStrictEqual(first.profileDir, second.profileDir)
      const fs = yield* FileSystem.FileSystem
      for (const directory of [profilesRoot, `${profilesRoot}/claude`, first.profileDir ?? '']) {
        const info = yield* fs.stat(directory)
        assert.strictEqual(info.mode & 0o777, 0o700, directory)
      }
      assert.deepInclude(first, { kind: 'claude', host: 'local', enabled: true, priority: 0, secret: null, allowExtraUsage: false })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('an API-key account stores only the secret reference and needs a provider', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      const missing = yield* Effect.flip(kernel.invoke(accountsAdd, { kind: 'api', secret: 'secret:DEEPSEEK_KEY' }))
      assert.strictEqual(missing._tag, 'InvalidAccount')
      const pasted = yield* Effect.flip(kernel.invokeEncoded('accounts.add', { kind: 'api', provider: 'deepseek', secret: sentinel }))
      assert.strictEqual(pasted._tag, 'InvalidInput')
      assert.notInclude(JSON.stringify(pasted), sentinel.slice(3))
      const account = yield* kernel.invoke(accountsAdd, { kind: 'api', provider: 'deepseek', secret: 'secret:DEEPSEEK_KEY' })
      assert.deepInclude(account, { profileDir: null, secret: 'secret:DEEPSEEK_KEY', provider: 'deepseek' })
      const wrong = yield* Effect.flip(kernel.invoke(accountsAdd, { kind: 'codex', secret: 'secret:X' }))
      assert.strictEqual(wrong._tag, 'InvalidAccount')
    }),
  )

  it.effect('rejects a duplicate id, a missing adopted profile and a remote account without a profile path', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'max', kind: 'claude' })
      assert.strictEqual((yield* Effect.flip(kernel.invoke(accountsAdd, { id: 'max', kind: 'codex' })))._tag, 'AccountExists')
      assert.strictEqual((yield* Effect.flip(kernel.invoke(accountsAdd, { kind: 'claude', profileDir: '/definitely/not/here' })))._tag, 'InvalidAccount')
      const remote = yield* Effect.flip(kernel.invoke(accountsAdd, { kind: 'codex', host: 'worker-1' }))
      assert.strictEqual(remote._tag, 'InvalidAccount')
      assert.match(remote._tag === 'InvalidAccount' ? remote.hint : '', /profileDir/)
    }),
  )
})

describe('enable, disable, remove', () => {
  it.effect('disable keeps the account listed and out of routing; enable reverses it', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'a', kind: 'codex' })
      yield* kernel.invoke(accountsDisable, { account: 'a' })
      assert.isFalse((yield* kernel.invoke(accountsList, {}))[0]?.account.enabled)
      const none = yield* Effect.flip(kernel.invoke(accountsSelect, { kind: 'codex' }))
      assert(none._tag === 'NoAccountAvailable')
      assert.deepStrictEqual(none.skipped, [{ account: 'a', reason: 'disabled; enable it with accounts.enable' }])
      yield* kernel.invoke(accountsEnable, { account: 'a' })
      assert.strictEqual((yield* kernel.invoke(accountsSelect, { kind: 'codex' })).account.id, 'a')
    }),
  )

  it.effect('remove requires confirm: true and deletes only a profile maocode created', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      const owned = yield* kernel.invoke(accountsAdd, { id: 'owned', kind: 'claude' })
      const unconfirmed = yield* Effect.flip(kernel.invokeEncoded('accounts.remove', { account: 'owned' }))
      assert.strictEqual(unconfirmed._tag, 'InvalidInput')
      const adopted = yield* kernel.invoke(accountsAdd, { id: 'adopted', kind: 'claude', profileDir: owned.profileDir ?? '' })
      assert.deepStrictEqual(yield* kernel.invoke(accountsRemove, { account: 'adopted', confirm: true, deleteProfile: true }), {
        account: 'adopted',
        profileDeleted: false,
      })
      const fs = yield* FileSystem.FileSystem
      assert.isTrue(yield* fs.exists(adopted.profileDir ?? ''))
      assert.deepStrictEqual(yield* kernel.invoke(accountsRemove, { account: 'owned', confirm: true, deleteProfile: true }), {
        account: 'owned',
        profileDeleted: true,
      })
      assert.isFalse(yield* fs.exists(owned.profileDir ?? ''))
      assert.deepStrictEqual(yield* kernel.invoke(accountsList, {}), [])
      assert.strictEqual((yield* Effect.flip(kernel.invoke(accountsRemove, { account: 'owned', confirm: true })))._tag, 'AccountNotFound')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('accounts.select', () => {
  const three = (kernel: KernelShape) =>
    Effect.all([
      kernel.invoke(accountsAdd, { id: 'low', kind: 'claude', priority: 2 }),
      kernel.invoke(accountsAdd, { id: 'high', kind: 'claude', priority: 0 }),
      kernel.invoke(accountsAdd, { id: 'mid', kind: 'claude', priority: 1 }),
    ])

  it.effect('priority picks the lowest priority and lists the rest as alternatives', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* three(kernel)
      const selection = yield* kernel.invoke(accountsSelect, { kind: 'claude' })
      assert.strictEqual(selection.account.id, 'high')
      assert.deepStrictEqual(selection.alternatives, ['mid', 'low'])
      assert.strictEqual(selection.strategy, 'priority')
    }),
  )

  it.effect('round-robin spreads selections over every usable account', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ accounts: { strategy: 'round-robin' } })
      yield* three(kernel)
      const picked: Array<string> = []
      for (const step of [1, 2, 3, 4]) {
        yield* TestClock.adjust(step)
        picked.push((yield* kernel.invoke(accountsSelect, { kind: 'claude' })).account.id)
      }
      assert.deepStrictEqual(picked, ['high', 'mid', 'low', 'high'])
    }),
  )

  it.effect('sticky keeps a thread on its account while it stays usable, and moves it when it is exhausted', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* three(kernel)
      const pinned = yield* kernel.invoke(accountsSelect, { kind: 'claude', strategy: 'round-robin', thread: 't1' })
      yield* TestClock.adjust(1)
      yield* kernel.invoke(accountsSelect, { kind: 'claude', strategy: 'round-robin', thread: 't2' })
      assert.strictEqual((yield* kernel.invoke(accountsSelect, { kind: 'claude', strategy: 'sticky', thread: 't1' })).account.id, pinned.account.id)
      yield* kernel.invoke(accountsMarkRefused, { account: pinned.account.id, refusal: 'quota', message: 'usage limit reached' })
      const moved = yield* kernel.invoke(accountsSelect, { kind: 'claude', strategy: 'sticky', thread: 't1' })
      assert.notStrictEqual(moved.account.id, pinned.account.id)
      assert.strictEqual((yield* kernel.invoke(accountsSelect, { kind: 'claude', strategy: 'sticky', thread: 't1' })).account.id, moved.account.id)
    }),
  )

  it.effect('a quota refusal skips the account until the cool-down, then it is used again', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ accounts: { exhaustedCooldownMs: 10 * minute } })
      yield* three(kernel)
      const view = yield* kernel.invoke(accountsMarkRefused, { account: 'high', refusal: 'quota', message: 'Claude AI usage limit reached' })
      assert.isTrue(view.quota?.exhausted)
      assert.strictEqual(view.quota?.exhaustedUntil, 10 * minute)
      const fallback = yield* kernel.invoke(accountsSelect, { kind: 'claude' })
      assert.strictEqual(fallback.account.id, 'mid')
      assert.match(fallback.skipped.find(entry => entry.account === 'high')?.reason ?? '', /quota exhausted until .*usage limit reached/)
      yield* TestClock.adjust(10 * minute)
      assert.strictEqual((yield* kernel.invoke(accountsSelect, { kind: 'claude' })).account.id, 'high')
      assert.isFalse((yield* kernel.invoke(accountsList, {})).find(entry => entry.account.id === 'high')?.quota?.exhausted)
    }),
  )

  it.effect('a sign-in refusal skips the account; exclude skips the ones a request already tried', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* three(kernel)
      yield* kernel.invoke(accountsMarkRefused, { account: 'high', refusal: 'auth', message: 'Not logged in' })
      const selection = yield* kernel.invoke(accountsSelect, { kind: 'claude', exclude: ['mid'] })
      assert.strictEqual(selection.account.id, 'low')
      assert.deepStrictEqual(
        selection.skipped.map(entry => entry.account),
        ['mid', 'high'],
      )
      const none = yield* Effect.flip(kernel.invoke(accountsSelect, { kind: 'claude', exclude: ['mid', 'low'] }))
      assert(none._tag === 'NoAccountAvailable')
      assert.match(none.hint, /accounts\.login/)
    }),
  )

  it.effect('labels and hosts narrow the candidates; an unknown strategy says which ones exist', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'team', kind: 'codex', labels: ['team'] })
      yield* kernel.invoke(accountsAdd, { id: 'solo', kind: 'codex', priority: -1 })
      assert.strictEqual((yield* kernel.invoke(accountsSelect, { kind: 'codex', labels: ['team'] })).account.id, 'team')
      assert.strictEqual((yield* Effect.flip(kernel.invoke(accountsSelect, { kind: 'codex', host: 'worker-9' })))._tag, 'NoAccountAvailable')
      const unknown = yield* Effect.flip(kernel.invoke(accountsSelect, { kind: 'codex', strategy: 'cheapest' }))
      assert(unknown._tag === 'InvalidAccount')
      assert.match(unknown.hint, /most-remaining/)
    }),
  )
})

describe('external agent turns', () => {
  it.effect('agent.external.account leases the selected profile as environment; a refusal moves the next lease', () =>
    Effect.gen(function* () {
      const { kernel, profilesRoot } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude' })
      yield* kernel.invoke(accountsAdd, { id: 'cc-b', kind: 'claude', priority: 1 })
      const lease = yield* kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [] })
      assert.deepStrictEqual(lease, {
        account: 'cc-a',
        environment: { CLAUDE_CONFIG_DIR: `${profilesRoot}/claude/cc-a`, ANTHROPIC_API_KEY: null, ANTHROPIC_AUTH_TOKEN: null, CLAUDE_CODE_OAUTH_TOKEN: null },
      })
      const answer = yield* kernel.invoke(agentExternalAccountFailed, {
        agent: 'claude-code',
        threadId: 't1',
        account: 'cc-a',
        reason: 'quota',
        message: 'Claude AI usage limit reached',
      })
      assert.deepStrictEqual(answer, { retry: true })
      const next = yield* kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: ['cc-a'] })
      assert.strictEqual(next.account, 'cc-b')
      // The refusal is recorded, so a later turn skips cc-a without trying it.
      assert.strictEqual((yield* kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't2', exclude: [] })).account, 'cc-b')
      const codex = yield* kernel.invoke(agentExternalAccount, { agent: 'codex', threadId: 't1', exclude: [] })
      assert.deepStrictEqual(codex, { account: null, environment: {} }, 'no codex account: the CLI keeps its own login')
      const exhausted = yield* Effect.flip(kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: ['cc-b'] }))
      assert(exhausted._tag === 'ExternalAccountUnavailable')
      assert.match(exhausted.message, /cc-a \(quota exhausted/)
    }),
  )
})

describe('API-key accounts never expose the key', () => {
  it.effect('status checks the reference resolves; login, list, errors and spans never contain the value', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'ds', kind: 'api', provider: 'deepseek', secret: 'secret:DS_KEY' })
      const resolved = yield* kernel.invoke(accountsStatus, { account: 'ds' }).pipe(withEnv({ DS_KEY: sentinel }), Effect.provideService(Tracer.Tracer, tracer))
      assert.deepInclude(resolved, { state: 'authenticated', method: 'api-key', detail: 'secret:DS_KEY resolves' })
      const missing = yield* kernel.invoke(accountsStatus, { account: 'ds' }).pipe(withEnv({}), Effect.provideService(Tracer.Tracer, tracer))
      assert.strictEqual(missing.state, 'unauthenticated')
      assert.match(missing.detail, /DS_KEY is not set/)
      const login = yield* kernel.invoke(accountsLogin, { account: 'ds' }).pipe(withEnv({ DS_KEY: sentinel }))
      assert.strictEqual(login.shell, 'export DS_KEY=…')
      const everything = JSON.stringify([
        resolved,
        missing,
        login,
        yield* kernel.invoke(accountsList, {}),
        spans.map(span => ({ name: span.name, attributes: [...span.attributes.entries()], events: span.events })),
      ])
      assert.notInclude(everything, sentinel)
    }),
  )
})
