import {
  agentExternalAccount,
  agentExternalAccountFailed,
  agentExternalRateLimits,
  type ExternalAccountLease,
  ExternalAccountUnavailable,
} from '@maocode/agent-runtimes'
import { contribute, definePlugin, KernelHandle } from '@maocode/kernel'
import { Secrets } from '@maocode/models'
import { migrate } from '@maocode/storage-sqlite'
import { Config, Effect, FileSystem, Option, Path, Schema, Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { type AccountsSettings, makeAccounts } from './accounts.ts'
import {
  type AccountKind,
  accountsAdd,
  accountsAdopt,
  accountsDetect,
  accountsDisable,
  accountsEnable,
  accountsList,
  accountsLogin,
  accountsMarkRefused,
  accountsObserveRateLimits,
  accountsOperations,
  accountsQuota,
  accountsRank,
  accountsRefresh,
  accountsRemove,
  accountsSelect,
  accountsStatus,
  localHost,
  NoAccountAvailable,
  type Skipped,
} from './contracts.ts'
import { Logins } from './detect.ts'
import { rankBy } from './strategies.ts'
import { makeStore, migrations } from './store.ts'
import { subscriptionRoute } from './subscription-route.ts'

import { AiAccountsOptions } from './options.ts'

export { AiAccountsOptions }

const defaultAgents = {
  'claude-code': 'claude',
  codex: 'codex',
  opencode: 'opencode',
  copilot: 'copilot',
  vibe: 'vibe',
} satisfies Record<string, Exclude<AccountKind, 'api'>>
const minute = 60_000

const defaultProfilesRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  const home = yield* Config.option(Config.String('MAOCODE_HOME'))
  if (Option.isSome(home)) return path.join(home.value, 'ai-accounts', 'profiles')
  const user = yield* Config.String('HOME')
  return path.join(user, '.maocode', 'ai-accounts', 'profiles')
})

/**
 * Several subscription and API-key accounts per provider, each CLI account in its own profile directory, chosen per
 * turn by a strategy, with quota fallback. Subscriptions are only ever used through the provider's official CLI.
 * Setup needs `SqlClient`, `FileSystem`, `Path` and a `ChildProcessSpawner`; `Secrets` (from `@maocode/models`) is
 * optional and checks API-key accounts.
 */
export const aiAccountsPlugin = (options: AiAccountsOptions = {}) =>
  definePlugin({
    id: 'ai-accounts',
    version: '0.1.0',
    operations: [...accountsOperations, agentExternalAccount, agentExternalAccountFailed, agentExternalRateLimits],
    setup: Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(AiAccountsOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'ai-accounts', migrations })
      const store = makeStore(sql)
      const settings: AccountsSettings = {
        profilesRoot: decoded.profilesRoot ?? (yield* defaultProfilesRoot),
        strategy: decoded.strategy ?? 'priority',
        statusTtlMs: decoded.statusTtlMs ?? 5 * minute,
        quotaTtlMs: decoded.quotaTtlMs ?? 5 * minute,
        exhaustedCooldownMs: decoded.exhaustedCooldownMs ?? 15 * minute,
        probeOnSelect: decoded.probeOnSelect ?? true,
        probeDeadline: decoded.probeDeadlineMs ?? 2_000,
        cliTimeout: decoded.cliTimeoutMs ?? 20_000,
        loginTimeout: decoded.loginTimeoutMs ?? 15 * minute,
        cli: decoded.cli ?? {},
        defaultProfiles: yield* Logins.defaults(yield* Path.Path),
      }
      const accounts = makeAccounts({
        store,
        settings,
        spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
        fs: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        secrets: yield* Effect.serviceOption(Secrets),
        scope: yield* Scope.Scope,
      })
      if (decoded.refreshIntervalMs !== undefined) {
        const every = decoded.refreshIntervalMs
        const handle = yield* KernelHandle
        const sweep = Effect.flatMap(handle.ready, kernel => kernel.invoke(accountsRefresh, { host: localHost })).pipe(
          Effect.catchCause(cause => Effect.logWarning('background account refresh failed; the next one retries', { cause })),
        )
        // Sleep first: a boot never pays for process starts.
        yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep(every), sweep)))
      }
      const agents = decoded.agents ?? defaultAgents
      const remoteTurns = decoded.remoteTurns ?? false

      const strategies = [
        contribute(accountsRank).impl({ name: 'priority', match: { keys: ['priority'] }, run: input => Effect.succeed(rankBy.priority(input.candidates)) }),
        contribute(accountsRank).impl({
          name: 'most-remaining',
          match: { keys: ['most-remaining'] },
          run: input => Effect.succeed(rankBy.mostRemaining(input.candidates)),
        }),
        contribute(accountsRank).impl({
          name: 'round-robin',
          match: { keys: ['round-robin'] },
          run: input => Effect.succeed(rankBy.roundRobin(input.candidates)),
        }),
        contribute(accountsRank).impl({
          name: 'sticky',
          match: { keys: ['sticky'] },
          run: input =>
            Effect.map(input.thread === null ? Effect.succeed(null) : store.sticky(input.thread, input.kind), pinned =>
              rankBy.sticky(input.candidates, pinned),
            ),
        }),
      ]

      const agentIntegration = Object.entries(agents).flatMap(([agent, kind]) => [
        contribute(agentExternalAccount).impl({
          name: `account-${agent}`,
          match: { keys: [agent] },
          run: input =>
            Effect.gen(function* () {
              const configured = yield* store.list({ kind, host: localHost })
              // No local account of that kind: the CLI keeps its own default login, as without this plugin (a remote one
              // only when the installation opted in, since the turn then runs on that worker).
              if (configured.length === 0 && remoteTurns !== true) return { account: null, environment: {} }
              /** The lease for `host`, which is `local` here or the worker whose CLI profile the account uses. */
              const leaseAt = (host: string) =>
                accounts.select({ kind, host, thread: input.threadId, exclude: input.exclude }).pipe(
                  Effect.map((selection): ExternalAccountLease =>
                    host === localHost
                      ? { account: selection.account.id, environment: accounts.environmentOf(selection.account) }
                      : { account: selection.account.id, environment: accounts.environmentOf(selection.account), host },
                  ),
                  Effect.result,
                )
              const local = yield* leaseAt(localHost)
              if (local._tag === 'Success') return local.success
              if (remoteTurns !== true || local.failure._tag !== 'NoAccountAvailable') return yield* local.failure
              // The local profiles are spent or signed out: try the workers holding one, in account order, and keep the
              // first answer. Their refusals are collected too, so the failure names every account that was skipped.
              const hosts = [...new Set((yield* store.list({ kind })).map(stored => stored.account.host))].filter(host => host !== localHost)
              const skipped: Array<Skipped> = [...local.failure.skipped]
              // Sequential and early-exit on purpose: the first worker with a usable account answers, and no later host's
              // rounds are recorded for a turn it does not run.
              // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
              for (const host of hosts) {
                const attempt = yield* leaseAt(host)
                if (attempt._tag === 'Success') return attempt.success
                if (attempt.failure._tag === 'NoAccountAvailable') skipped.push(...attempt.failure.skipped)
              }
              return yield* new NoAccountAvailable({
                kind,
                skipped,
                // Nothing to sign in or enable: the way out is adding an account, the local hint already says where.
                hint:
                  skipped.length === 0
                    ? local.failure.hint
                    : 'Sign the skipped accounts in (accounts.login), enable one (accounts.enable), wait for a reset, or add another account.',
              })
            }).pipe(
              Effect.catchTags({
                NoAccountAvailable: error =>
                  Effect.fail(
                    new ExternalAccountUnavailable({
                      agent,
                      message: `no ${kind} account can run ${agent}: ${error.skipped.map(entry => `${entry.account} (${entry.reason})`).join('; ')}`,
                      hint: error.hint,
                    }),
                  ),
                AccountStoreFailure: error => Effect.fail(new ExternalAccountUnavailable({ agent, message: error.message, hint: error.hint })),
                InvalidAccount: error => Effect.fail(new ExternalAccountUnavailable({ agent, message: error.message, hint: error.hint })),
              }),
            ),
        }),
        contribute(agentExternalRateLimits).impl({
          name: `account-rate-limits-${agent}`,
          match: { keys: [agent] },
          run: input =>
            accounts.observeRateLimits({ account: input.account, windows: input.windows }).pipe(
              Effect.as({}),
              Effect.catch(error =>
                Effect.as(
                  Effect.logWarning('could not record the rate limits a turn reported; routing keeps the last reading', {
                    account: input.account,
                    error: error._tag,
                  }),
                  {},
                ),
              ),
            ),
        }),
        contribute(agentExternalAccountFailed).impl({
          name: `account-failed-${agent}`,
          match: { keys: [agent] },
          run: input =>
            accounts.markRefused({ account: input.account, refusal: input.reason, message: input.message.slice(0, 500) }).pipe(
              Effect.as({ retry: true }),
              Effect.catch(error =>
                Effect.as(Effect.logWarning('could not record the refused account; not retrying another one', { account: input.account, error: error._tag }), {
                  retry: false,
                }),
              ),
            ),
        }),
      ])

      // An external agent no `agents` entry maps (a custom `externalAgentPlugin`) keeps its CLI's own login, as
      // without this plugin; the keyed impls above win for the mapped ones (normal beats default strength).
      const unmapped = contribute(agentExternalAccount).impl({
        name: 'account-unmapped',
        strength: 'default',
        run: () => Effect.succeed({ account: null, environment: {} }),
      })

      return [
        unmapped,
        contribute(accountsList).impl({ name: 'sqlite', run: input => accounts.list(input) }),
        contribute(accountsAdd).impl({ name: 'sqlite', run: input => accounts.add(input) }),
        contribute(accountsDetect).impl({ name: 'files', run: () => accounts.detect() }),
        contribute(accountsAdopt).impl({ name: 'sqlite', run: input => accounts.adopt(input) }),
        contribute(accountsLogin).impl({ name: 'cli', run: input => accounts.login(input) }),
        contribute(accountsStatus).impl({ name: 'cli', run: input => accounts.status(input.account) }),
        contribute(accountsQuota).impl({ name: 'cli', run: input => accounts.quota(input.account) }),
        contribute(accountsEnable).impl({ name: 'sqlite', run: input => accounts.setEnabled(true)(input.account) }),
        contribute(accountsDisable).impl({ name: 'sqlite', run: input => accounts.setEnabled(false)(input.account) }),
        contribute(accountsRemove).impl({ name: 'sqlite', run: input => accounts.remove(input) }),
        contribute(accountsMarkRefused).impl({ name: 'sqlite', run: input => accounts.markRefused(input) }),
        contribute(accountsObserveRateLimits).impl({ name: 'sqlite', run: input => accounts.observeRateLimits(input) }),
        contribute(accountsRefresh).impl({ name: 'cli', run: input => accounts.refresh(input) }),
        contribute(accountsSelect).impl({ name: 'strategies', run: input => accounts.select(input) }),
        ...strategies,
        ...agentIntegration,
        subscriptionRoute({ agents, list: accounts.list({ host: localHost }), status: accounts.status }),
      ]
    }),
  })
