import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount } from '@maocode/agent-runtime-contracts'
import { contribute, defineOperation, definePlugin, type KernelShape } from '@maocode/kernel'
import { Clock, Effect, Schema, Tracer } from 'effect'
import { TestClock } from 'effect/testing'
import { accountsAdd, accountsObserveRateLimits } from '../src/contracts.ts'
import { accountsKernel, recordingTracer } from './harness.ts'

const minute = 60_000

/**
 * A quota reading a CLI reported on its own turn stream: known, fresh, and no process start. `usedPercent` at 100 is the
 * plan spent until `resetsAt`, which is what a strict lease either holds for or refuses.
 */
const reported = (kernel: KernelShape, account: string, usedPercent: number, resetsAt: number) =>
  kernel.invoke(accountsObserveRateLimits, {
    account,
    windows: [{ id: 'five_hour', usedPercent, resetsAt, status: usedPercent >= 100 ? 'rejected' : 'allowed' }],
  })

/** The caller freezes strict quota per turn, so an ambient login never runs beside it. */
const strict = { strictQuota: true } as const

/** The accounts whose readings a call re-read through a CLI: a fresh reading is used as recorded, with no process. */
const reread = (spans: ReadonlyArray<Tracer.NativeSpan>) =>
  spans.filter(span => span.name === 'accounts refresh account').map(span => String(span.attributes.get('account.id')))

describe('a strict external lease', () => {
  it.effect('takes the fresh account of the same kind, never the unread or spent one, and starts no CLI to do it', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const { kernel, profilesRoot } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-spent', kind: 'claude' })
      // Read by nobody: no status and no quota, so nothing proves this account can run a turn.
      yield* kernel.invoke(accountsAdd, { id: 'cc-unread', kind: 'claude', priority: -1 })
      yield* kernel.invoke(accountsAdd, { id: 'cc-fresh', kind: 'claude', priority: 1 })
      const now = yield* Clock.currentTimeMillis
      yield* reported(kernel, 'cc-spent', 100, now + 40 * minute)
      yield* reported(kernel, 'cc-fresh', 20, now + 40 * minute)
      const lease = yield* kernel
        .invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], ...strict })
        .pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.strictEqual(lease.account, 'cc-fresh')
      assert.strictEqual(lease.environment.CLAUDE_CONFIG_DIR, `${profilesRoot}/claude/cc-fresh`)
      assert.deepStrictEqual(reread(spans), ['cc-unread'], 'only the unread account is re-read; a fresh reading is used as recorded')
    }),
  )

  it.effect('refuses with the earliest reset when every fresh account is spent', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-slow', kind: 'claude' })
      yield* kernel.invoke(accountsAdd, { id: 'cc-soon', kind: 'claude', priority: 1 })
      const now = yield* Clock.currentTimeMillis
      yield* reported(kernel, 'cc-slow', 100, now + 40 * minute)
      yield* reported(kernel, 'cc-soon', 100, now + 10 * minute)
      const failure = yield* Effect.flip(kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], ...strict }))
      assert(failure._tag === 'ExternalAccountUnavailable')
      assert.strictEqual(failure.resetAt, now + 10 * minute, 'the earliest account-ready moment, never the latest')
      assert.match(failure.message, /cc-slow \(quota exhausted until/)
      assert.match(failure.message, /cc-soon \(quota exhausted until/)
      assert.match(failure.hint, /resets at/)
    }),
  )

  it.effect('refuses, with no timer, when no account of the kind is configured or the agent maps to none', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      const missing = yield* Effect.flip(kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], ...strict }))
      assert(missing._tag === 'ExternalAccountUnavailable')
      assert.isUndefined(missing.resetAt, 'nothing is spent: there is no reset to wait for')
      assert.match(missing.hint, /accounts\.add/)

      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude' })
      const unmapped = yield* Effect.flip(kernel.invoke(agentExternalAccount, { agent: 'claude-hang', threadId: 't1', exclude: [], ...strict }))
      assert(unmapped._tag === 'ExternalAccountUnavailable')
      assert.isUndefined(unmapped.resetAt)
      assert.match(unmapped.message, /claude-hang/)
      // Without strict quota the CLI keeps its own login: the refusal above is the strict path's alone.
      assert.deepStrictEqual(yield* kernel.invoke(agentExternalAccount, { agent: 'claude-hang', threadId: 't1', exclude: [] }), {
        account: null,
        environment: {},
      })
    }),
  )

  it.effect('refuses without a timer when a positive reading expired and the bounded refresh failed', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude' })
      const now = yield* Clock.currentTimeMillis
      yield* reported(kernel, 'cc-a', 10, now + 40 * minute)
      // Past the quota TTL (5 min), and the harness points every CLI nowhere: the re-read fails and records nothing.
      yield* TestClock.adjust(10 * minute)
      const failure = yield* Effect.flip(
        kernel
          .invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], ...strict })
          .pipe(Effect.provideService(Tracer.Tracer, tracer)),
      )
      assert(failure._tag === 'ExternalAccountUnavailable')
      assert.isUndefined(failure.resetAt, 'a reading nobody could refresh proves nothing, so it names no timer')
      assert.match(failure.message, /stale/)
      assert.deepStrictEqual(reread(spans), ['cc-a'], 'the strict path tries the bounded official CLI read first')
    }),
  )

  it.effect('leases an explicitly required account and never swaps it; a wrong kind or a spent one is refused', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-first', kind: 'claude' })
      yield* kernel.invoke(accountsAdd, { id: 'cc-wanted', kind: 'claude', priority: 1 })
      yield* kernel.invoke(accountsAdd, { id: 'cx-other', kind: 'codex' })
      const now = yield* Clock.currentTimeMillis
      for (const id of ['cc-first', 'cc-wanted', 'cx-other']) yield* reported(kernel, id, 20, now + 40 * minute)
      const lease = yield* kernel.invoke(agentExternalAccount, {
        agent: 'claude-code',
        threadId: 't1',
        exclude: [],
        requiredAccount: 'cc-wanted',
        ...strict,
      })
      assert.strictEqual(lease.account, 'cc-wanted', 'the exact required account, not the strategy favourite')

      const wrongKind = yield* Effect.flip(
        kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], requiredAccount: 'cx-other', ...strict }),
      )
      assert(wrongKind._tag === 'ExternalAccountUnavailable')
      assert.isUndefined(wrongKind.resetAt)
      assert.match(wrongKind.message, /cx-other \(it is a codex account/)

      yield* reported(kernel, 'cc-wanted', 100, now + 7 * minute)
      const spent = yield* Effect.flip(
        kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], requiredAccount: 'cc-wanted', ...strict }),
      )
      assert(spent._tag === 'ExternalAccountUnavailable')
      assert.strictEqual(spent.resetAt, now + 7 * minute, 'a spent required account answers its own reset, never another account')
    }),
  )
})

/** The shape of fleet's `fleet.run`, which ai-accounts calls by id to create a remote profile. */
const fleetRun = defineOperation({
  id: 'fleet.run',
  kind: 'mutation',
  input: Schema.Struct({
    command: Schema.String,
    workerId: Schema.optionalKey(Schema.String),
    placement: Schema.optionalKey(Schema.String),
    timeoutMs: Schema.optionalKey(Schema.Number),
  }),
  output: Schema.Struct({
    placement: Schema.Struct({ workerId: Schema.String }),
    result: Schema.Struct({ exitCode: Schema.NullOr(Schema.Number), stdout: Schema.String, stderr: Schema.String }),
  }),
})

/** A stand-in for the worker holding a profile: the claim here is which account is leased, never the remote command. */
const standInWorker = definePlugin({
  id: 'fake-fleet',
  version: '1.0.0',
  operations: [fleetRun],
  setup: Effect.succeed([
    contribute(fleetRun).impl({
      name: 'stand-in',
      run: input => Effect.succeed({ placement: { workerId: input.workerId ?? 'here' }, result: { exitCode: 0, stdout: '', stderr: '' } }),
    }),
  ]),
})

describe('a strict lease across hosts', () => {
  const remoteOnly = (kernel: KernelShape, id: string) =>
    kernel.invoke(accountsAdd, { id, kind: 'claude', host: 'w1', profileDir: `/srv/maocode/profiles/claude/${id}` })

  it.effect('takes the worker-held account when this machine has none eligible and turns on workers are opt-in', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ accounts: { remoteTurns: true, probeOnSelect: false }, plugins: [standInWorker] })
      yield* kernel.invoke(accountsAdd, { id: 'cc-local', kind: 'claude' })
      yield* remoteOnly(kernel, 'cc-remote')
      const now = yield* Clock.currentTimeMillis
      yield* reported(kernel, 'cc-local', 100, now + 30 * minute)
      yield* reported(kernel, 'cc-remote', 40, now + 30 * minute)
      const lease = yield* kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], ...strict })
      assert.strictEqual(lease.account, 'cc-remote')
      assert.strictEqual(lease.host, 'w1')
      assert.strictEqual(lease.environment.CLAUDE_CONFIG_DIR, '/srv/maocode/profiles/claude/cc-remote')
    }),
  )

  it.effect('refuses instead of falling back to the ambient login while remote turns are off', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ accounts: { probeOnSelect: false }, plugins: [standInWorker] })
      yield* remoteOnly(kernel, 'cc-remote')
      const now = yield* Clock.currentTimeMillis
      yield* reported(kernel, 'cc-remote', 40, now + 30 * minute)
      const failure = yield* Effect.flip(kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [], ...strict }))
      assert(failure._tag === 'ExternalAccountUnavailable')
      assert.isUndefined(failure.resetAt)
      assert.match(failure.hint, /remoteTurns/, 'the way out names the setting that would make the worker-held account usable')
    }),
  )
})
