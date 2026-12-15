import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { Clock, Effect } from 'effect'
import { accountsAdd, accountsMarkRefused, accountsQuota, accountsStatus } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

const boot = () =>
  accountsKernel({
    accounts: {
      vibeAppServer: { binary: process.execPath, args: [new URL('./fixtures/fake-vibe-app-server.mjs', import.meta.url).pathname] },
    },
  })
const ask = (requiredAccount: string) => ({ agent: 'vibe', threadId: 'vibe-proof', exclude: [], strictQuota: true, requiredAccount })

describe("Vibe's own status and strict quota admission", () => {
  it.live('admits only the named signed-in profile and labels its missing quota as unreported', () =>
    Effect.gen(function* () {
      const { kernel, profilesRoot } = yield* boot()
      yield* kernel.invoke(accountsAdd, { id: 'keyed', kind: 'vibe' })
      yield* kernel.invoke(accountsAdd, { id: 'oidc', kind: 'vibe', priority: -1 })
      const status = yield* kernel.invoke(accountsStatus, { account: 'keyed' })
      assert.deepInclude(status, { state: 'authenticated', method: 'api-key' })
      assert.deepInclude(yield* kernel.invoke(accountsStatus, { account: 'oidc' }), { state: 'authenticated', method: 'vibe-oidc' })
      const quota = yield* kernel.invoke(accountsQuota, { account: 'keyed' })
      assert.deepInclude(quota, { state: 'unreported', remainingPercent: null, exhausted: false, windows: [] })
      const lease = yield* kernel.invoke(agentExternalAccount, ask('keyed'))
      assert.deepInclude(lease, { account: 'keyed', quota: 'unreported', environment: { VIBE_HOME: `${profilesRoot}/vibe/keyed` } })
      assert.notInclude(JSON.stringify([status, quota, lease]), 'SENTINEL')
    }),
  )

  it.live('keeps failed or malformed reads unknown and refuses the exact binding', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot()
      for (const account of ['read-failed', 'odd-reply']) {
        yield* kernel.invoke(accountsAdd, { id: account, kind: 'vibe' })
        assert.strictEqual((yield* kernel.invoke(accountsStatus, { account })).state, 'unknown')
        assert.strictEqual((yield* kernel.invoke(accountsQuota, { account })).state, 'unknown')
        const failure = yield* Effect.flip(kernel.invoke(agentExternalAccount, ask(account)))
        assert(failure._tag === 'ExternalAccountUnavailable')
        assert.isUndefined(failure.resetAt)
        assert.match(failure.message, /sign-in unknown/)
        assert.notInclude(JSON.stringify(failure), 'SENTINEL')
      }
    }),
  )

  it.live('does not count the ambient keyring as a profile sign-in', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot()
      yield* kernel.invoke(accountsAdd, { id: 'ambient-keyring', kind: 'vibe' })
      yield* kernel.invoke(accountsAdd, { id: 'signed-out', kind: 'vibe' })
      assert.strictEqual((yield* kernel.invoke(accountsStatus, { account: 'ambient-keyring' })).state, 'unknown')
      assert.strictEqual((yield* kernel.invoke(accountsStatus, { account: 'signed-out' })).state, 'unauthenticated')
    }),
  )

  it.live('refreshes an unread profile for strict admission but preserves a subsequent provider quota hold', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot()
      yield* kernel.invoke(accountsAdd, { id: 'keyed', kind: 'vibe' })
      const lease = yield* kernel.invoke(agentExternalAccount, ask('keyed'))
      assert.deepInclude(lease, { account: 'keyed', quota: 'unreported' })
      const until = (yield* Clock.currentTimeMillis) + 60_000
      yield* kernel.invoke(accountsMarkRefused, { account: 'keyed', refusal: 'quota', message: '429: account allowance', until })
      assert.deepInclude(yield* kernel.invoke(accountsQuota, { account: 'keyed' }), { state: 'unreported', exhausted: true, exhaustedUntil: until })
      const failure = yield* Effect.flip(kernel.invoke(agentExternalAccount, ask('keyed')))
      assert(failure._tag === 'ExternalAccountUnavailable')
      assert.strictEqual(failure.resetAt, until)
    }),
  )
})
