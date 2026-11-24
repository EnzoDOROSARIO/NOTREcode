import { agentExternalAccount, agentExternalAccountFailed, agentExternalRateLimits, ExternalAccountUnavailable } from '@maocode/agent-runtimes'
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
} from './contracts.ts'
import { rankBy } from './strategies.ts'
import { makeStore, migrations } from './store.ts'

const CliOverride = Schema.Struct({ binary: Schema.String, args: Schema.optionalKey(Schema.Array(Schema.String)) })
const Millis = Schema.Int.check(Schema.isGreaterThan(0))

export const AiAccountsOptions = Schema.Struct({
  /** Where new private profiles go (`<root>/<kind>/<id>`). Default: `$MAOCODE_HOME/ai-accounts/profiles`, else `~/.maocode/…`. */
  profilesRoot: Schema.optionalKey(Schema.String),
  /** The default `accounts.select` strategy: priority (default), most-remaining, round-robin, sticky, or a contributed one. */
  strategy: Schema.optionalKey(Schema.String),
  /**
   * Re-read stale auth status and quota on `accounts.select` through the CLIs (at most one process per stale account and
   * TTL, no tokens), waiting at most `probeDeadlineMs`. Default true. False: routing uses only what `accounts.status`,
   * `accounts.quota`, turn reports and runtime refusals recorded.
   */
  probeOnSelect: Schema.optionalKey(Schema.Boolean),
  /** How long a select waits for its stale reads before routing on the recorded readings; the reads still land. Default 2 s. */
  probeDeadlineMs: Schema.optionalKey(Millis),
  /** A recorded auth status is re-read after this. Default 5 minutes. */
  statusTtlMs: Schema.optionalKey(Millis),
  /** A recorded quota is re-read after this, or as soon as one of its plan windows resets. Default 5 minutes. */
  quotaTtlMs: Schema.optionalKey(Millis),
  /**
   * Also refresh stale local accounts in the background every this many milliseconds (`accounts.refresh`), so selects
   * rarely wait. Off by default: it spends process starts while nobody routes.
   */
  refreshIntervalMs: Schema.optionalKey(Millis),
  /** How long a runtime-reported exhaustion lasts when the provider reported no reset. Default 15 minutes. */
  exhaustedCooldownMs: Schema.optionalKey(Millis),
  /** Per CLI call (status, quota). Default 20 s. */
  cliTimeoutMs: Schema.optionalKey(Millis),
  /** For `accounts.login` in interactive mode. Default 15 minutes. */
  loginTimeoutMs: Schema.optionalKey(Millis),
  /** Override a CLI binary (and leading args) per kind. */
  cli: Schema.optionalKey(
    Schema.Struct({
      claude: Schema.optionalKey(CliOverride),
      codex: Schema.optionalKey(CliOverride),
      opencode: Schema.optionalKey(CliOverride),
      copilot: Schema.optionalKey(CliOverride),
    }),
  ),
  /** External agent id → account kind it runs as. Default `{ 'claude-code': 'claude', codex: 'codex' }`; `{}` turns the integration off. */
  agents: Schema.optionalKey(Schema.Record(Schema.String, Schema.Literals(['claude', 'codex', 'opencode', 'copilot']))),
})
export type AiAccountsOptions = typeof AiAccountsOptions.Type

const defaultAgents = { 'claude-code': 'claude', codex: 'codex' } satisfies Record<string, Exclude<AccountKind, 'api'>>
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
              // No account of that kind: the CLI keeps its own default login, as without this plugin.
              if (configured.length === 0) return { account: null, environment: {} }
              const selection = yield* accounts.select({ kind, thread: input.threadId, exclude: input.exclude })
              return { account: selection.account.id, environment: accounts.environmentOf(selection.account) }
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

      return [
        contribute(accountsList).impl({ name: 'sqlite', run: input => accounts.list(input) }),
        contribute(accountsAdd).impl({ name: 'sqlite', run: input => accounts.add(input) }),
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
      ]
    }),
  })
