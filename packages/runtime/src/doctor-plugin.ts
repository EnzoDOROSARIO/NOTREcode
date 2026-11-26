import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { healthList } from '@maocode/observability'
import { pluginsHistory } from '@maocode/plugin-host/contracts'
import { Cause, Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { RuntimeConfig, RuntimeProfile } from './config.ts'
import { type DoctorFinding, installationDoctor } from './doctor-contracts.ts'
import { PluginControl } from './plugin-control.ts'
import { runtimeInfo } from './runtime-plugin.ts'
import { trustStatus } from './trust.ts'

const megabytes = (bytes: number) => Math.round(bytes / (1024 * 1024))

const ok = (check: string, summary: string): DoctorFinding => ({ check, status: 'ok', summary, hint: null })
const skipped = (check: string, summary: string): DoctorFinding => ({ check, status: 'skipped', summary, hint: null })
const warn = (check: string, summary: string, hint: string): DoctorFinding => ({ check, status: 'warn', summary, hint })
const fail = (check: string, summary: string, hint: string): DoctorFinding => ({ check, status: 'fail', summary, hint })

/** The worst status, ignoring `skipped`: a check whose plugin is off is not a problem, so it never raises `worst`. */
const worstOf = (findings: ReadonlyArray<DoctorFinding>): 'ok' | 'warn' | 'fail' =>
  findings.reduce<'ok' | 'warn' | 'fail'>((current, finding) => {
    if (finding.status === 'fail') return 'fail'
    if (finding.status === 'warn') return current === 'fail' ? 'fail' : 'warn'
    return current
  }, 'ok')

const defaultDiskWarnMegabytes = 1024

/** What a failed encoded call carries: a kernel error keeps the operation's error inside its `error` field. */
const FailedCall = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.Unknown),
})
const decodeFailedCall = Schema.decodeUnknownOption(FailedCall)

/** A failure's one-line detail, from the outermost message or the operation error a kernel error wraps. */
const failureText = (error: unknown) => {
  if (error instanceof Error && error.message !== '') return error.message
  const failed = Option.getOrUndefined(decodeFailedCall(error))
  if (failed === undefined) return String(error)
  if (failed.message !== undefined && failed.message !== '') return failed.message
  const inner = Option.getOrUndefined(decodeFailedCall(failed.error))
  return inner?.message ?? (typeof failed.error === 'string' ? failed.error : undefined) ?? failed.hint ?? failed._tag ?? 'the call failed'
}

/** The stored auth of one account, decoded locally so the `accounts` check needs no ai-accounts dependency. */
const AccountsView = Schema.Array(
  Schema.Struct({
    account: Schema.Struct({ id: Schema.String, enabled: Schema.Boolean }),
    auth: Schema.NullOr(Schema.Struct({ state: Schema.String, detail: Schema.String })),
  }),
)

/** `models.recommend` as much as this check needs: whether any route can answer a turn, and which one. */
const ModelView = Schema.Struct({
  recommended: Schema.String,
  fallback: Schema.Boolean,
  /** Absent from an older models plugin: a non-fallback recommendation answers either way. */
  usable: Schema.optionalKey(Schema.Boolean),
})

/** What `plugins.list` reports of each plugin's unmet requirements, decoded locally so the check needs no manager dependency. */
const RequirementsView = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    missing: Schema.Array(
      Schema.Struct({ id: Schema.String, wanted: Schema.optionalKey(Schema.String), found: Schema.optionalKey(Schema.String), fix: Schema.String }),
    ),
  }),
)

/** `mao doctor`: the generated command, MCP tool, agent tool and web palette action of one exposed query. */
const exposures = exposeTools({
  name: 'doctor',
  entries: [
    {
      _tag: 'Tool',
      operation: installationDoctor.id,
      cli: { path: ['doctor'] },
      render: {
        _tag: 'Text',
        lines: [{ each: 'findings', lines: ['{status|pad:8}{check|pad:10}{summary}', '[[          → {hint}]]'] }, 'worst: {worst}'],
      },
    },
  ],
})

/** `MAOCODE_LKG_ROOT` when set and non-empty, `<home>/lkg` otherwise: the same rule as `apps/cli/src/lkg/store.ts`. */
const lkgRootOf = Effect.fn('doctor lkg root')(function* (home: string) {
  const path = yield* Path.Path
  const variable = yield* Config.option(Config.String('MAOCODE_LKG_ROOT')).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const configured = Option.filter(variable, value => value.length > 0)
  return Option.match(configured, { onNone: () => path.join(home, 'lkg'), onSome: value => path.resolve(value) })
})

/**
 * `installation.doctor`: one exposed query that every channel gets from one declaration (golden rule 3). Each check is a
 * small effect that answers a finding instead of failing, so one broken area never hides the others; a check whose
 * plugin is off answers `skipped`. Other plugins append findings with a `finalize` contribution (golden rule 2).
 */
export const doctorPlugin = definePlugin({
  id: 'doctor',
  version: '0.1.0',
  operations: [installationDoctor],
  setup: Effect.gen(function* () {
    const config = yield* RuntimeConfig
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const sql = yield* SqlClient.SqlClient
    const control = yield* PluginControl
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | SqlClient.SqlClient>()
    const runtimeOf = Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(runtimeInfo, {}))

    const homeCheck = Effect.fn('doctor home')(function* () {
      const probe = path.join(config.home, '.doctor-probe')
      const writable = yield* fs.writeFileString(probe, 'doctor').pipe(
        Effect.andThen(fs.remove(probe)),
        Effect.as(true),
        Effect.catchCause(() => Effect.succeed(false)),
      )
      if (writable) return ok('home', `${config.home} is writable`)
      return fail('home', `${config.home} is not writable`, `Make ${config.home} writable or set MAOCODE_HOME to a directory this user owns.`)
    })

    const databaseCheck = Effect.fn('doctor database')(function* () {
      const database = yield* sql`SELECT 1 AS one`.pipe(
        Effect.as(true),
        Effect.catchCause(() => Effect.succeed(false)),
      )
      if (database) return ok('database', `${config.sqlite} opens and answers a query`)
      return fail(
        'database',
        `${config.sqlite} does not answer`,
        `Check that ${config.sqlite} is readable, or set dataDir/sqlite in ${config.home}/config.json.`,
      )
    })

    const configCheck = Effect.fn('doctor config')(function* () {
      const runtime = yield* runtimeOf
      const keys = runtime.pendingRestart.map(each => each.key)
      if (keys.length === 0) return ok('config', `every saved setting applies (${config.home} config decoded)`)
      return warn('config', `${keys.length} saved setting(s) wait for a restart: ${keys.join(', ')}`, `Restart \`mao serve\` so ${keys.join(', ')} apply.`)
    })

    const pluginsCheck = Effect.fn('doctor plugins')(function* () {
      const kernel = yield* Kernel
      // A hand-edited config is applied without a boot check, so an enabled plugin whose manifest requirements are unmet
      // only shows here (and in `plugins.list`): name it with the fix, or nothing tells the user why it does not work.
      // Only a missing operation means the plugin manager is off; a list that cannot be read is not "nothing unmet".
      const listed = yield* kernel.invokeEncoded('plugins.list', {}).pipe(
        Effect.flatMap(encoded => Schema.decodeUnknownEffect(RequirementsView)(encoded)),
        Effect.map(plugins => ({ _tag: 'listed' as const, unmet: plugins.filter(plugin => plugin.missing.length > 0) })),
        Effect.catchTag('ResolutionError', () => Effect.succeed({ _tag: 'listed' as const, unmet: [] })),
        Effect.catch(error => Effect.succeed({ _tag: 'failed' as const, detail: failureText(error) })),
      )
      if (listed._tag === 'failed')
        return fail(
          'plugins',
          `the plugins could not be listed: ${listed.detail}`,
          'Run `mao plugins list`; if that fails too, check the plugin manager store under dataDir in config.json, then run `mao doctor` again.',
        )
      const unmet = listed.unmet
      if (unmet.length > 0) {
        const described = unmet.flatMap(plugin =>
          plugin.missing.map(item =>
            item.wanted === undefined
              ? `${plugin.id}: ${item.id}\n→ ${item.fix}`
              : `${plugin.id}: ${item.id} wants ${item.wanted}, found ${item.found ?? 'unknown'}\n→ ${item.fix}`,
          ),
        )
        return warn('plugins', `${unmet.length} plugin(s) have unmet requirements: ${unmet.map(plugin => plugin.id).join(', ')}`, described.join('\n'))
      }
      const history = yield* kernel.invoke(pluginsHistory, {}).pipe(Effect.catchTag('ResolutionError', () => Effect.succeed(undefined)))
      if (history === undefined) return skipped('plugins', 'plugin-host is off')
      const rejected = history.filter(entry => entry.status === 'rejected')
      const reverted = history.filter(entry => entry.status === 'reverted')
      const latest = history.at(-1)
      const serving = latest === undefined ? 'no plugin file was tried' : `entry ${latest.id} serves`
      const hint = '`mao plugins history`, then `mao plugins revert <id>` or fix the plugin.'
      if (rejected.length > 0) return fail('plugins', `${rejected.length} plugin version(s) failed to load; ${serving}`, hint)
      if (reverted.length > 0) return warn('plugins', `${reverted.length} plugin version(s) were reverted; ${serving}`, hint)
      return ok(
        'plugins',
        history.length === 0 ? 'no plugin file to try: nothing failed to load' : `${history.length} plugin version(s) tried, none failed; ${serving}`,
      )
    })

    const trustCheck = Effect.fn('doctor trust')(function* () {
      const runtime = yield* runtimeOf
      if (runtime.project === null) return ok('trust', 'no project: nothing to trust')
      const kernel = yield* Kernel
      const report = yield* kernel
        .invoke(trustStatus, {})
        .pipe(Effect.catchTag('TrustError', error => Effect.succeed({ status: 'untrusted' as const, hint: error.hint })))
      if (report.status === 'trusted') return ok('trust', `${runtime.project} is trusted`)
      return warn('trust', `${runtime.project} is ${report.status}, so its .maocode/ does not load`, report.hint ?? '`mao trust` in the project directory.')
    })

    const lkgCheck = Effect.fn('doctor lkg')(function* () {
      const current = path.join(yield* lkgRootOf(config.home), 'current')
      const pinned = yield* fs.exists(current).pipe(Effect.orElseSucceed(() => false))
      if (pinned) return ok('lkg', `last known good build pinned at ${current}`)
      return warn(
        'lkg',
        `no last known good build under ${path.dirname(current)}`,
        '`mao lkg promote` stores this build as the last known good one; `mao lkg --help` lists the rest.',
      )
    })

    const accountsCheck = Effect.fn('doctor accounts')(function* () {
      const kernel = yield* Kernel
      // Only a missing operation means the plugin is off. A store that cannot answer is a real failure: saying "off"
      // would hide every account problem behind a skipped check.
      const listed = yield* kernel.invokeEncoded('accounts.list', {}).pipe(
        Effect.flatMap(encoded => Schema.decodeUnknownEffect(AccountsView)(encoded)),
        Effect.map(accounts => ({ _tag: 'listed' as const, accounts })),
        Effect.catchTag('ResolutionError', () => Effect.succeed({ _tag: 'off' as const })),
        Effect.catchCause(cause => Effect.succeed({ _tag: 'failed' as const, detail: failureText(Cause.squash(cause)) })),
      )
      if (listed._tag === 'off') return skipped('accounts', 'ai-accounts is off')
      if (listed._tag === 'failed')
        return fail(
          'accounts',
          `the accounts could not be listed: ${listed.detail}`,
          'Run `mao accounts list`; if that fails too, fix the ai-accounts store (dataDir in config.json) or disable the plugin with `mao plugins disable ai-accounts`.',
        )
      const signedOut = listed.accounts.filter(view => view.account.enabled && view.auth?.state === 'unauthenticated')
      // A profile declares the accounts a person expects; ai-accounts reconciles them on first use, so one still missing
      // here needs a person (an API key's models provider, a renamed id): say which, with the command that finishes it.
      const declared = Option.getOrElse(yield* Effect.serviceOption(RuntimeProfile), () => null)?.accounts ?? []
      const missing = declared.filter(account => !listed.accounts.some(view => view.account.id === account.name))
      if (signedOut.length === 0 && missing.length === 0) return ok('accounts', `${listed.accounts.length} account(s), every enabled one signed in`)
      const parts = [
        ...(missing.length === 0
          ? []
          : [`${missing.length} account(s) the active profile declares are not in the store: ${missing.map(account => account.name).join(', ')}`]),
        ...(signedOut.length === 0 ? [] : [`${signedOut.length} enabled account(s) are signed out: ${signedOut.map(view => view.account.id).join(', ')}`]),
      ]
      const [firstSignedOut] = signedOut
      const hint =
        missing.length === 0 && firstSignedOut !== undefined
          ? `mao accounts login ${firstSignedOut.account.id}`
          : '`mao accounts declare` creates the declared accounts it can (adopting an unused CLI login, or a private profile to sign in to) and names the ones only a person can add; `mao accounts list` shows what exists.'
      return warn('accounts', parts.join('; '), hint)
    })

    const modelCheck = Effect.fn('doctor model')(function* () {
      const kernel = yield* Kernel
      // Only a missing operation means the plugin is off. A recommendation that cannot be read is a real failure: calling
      // it "off" would hide every model problem behind a skipped check.
      const picked = yield* kernel.invokeEncoded('models.recommend', {}).pipe(
        Effect.flatMap(encoded => Schema.decodeUnknownEffect(ModelView)(encoded)),
        Effect.map(view => ({ _tag: 'read' as const, view })),
        Effect.catchTag('ResolutionError', () => Effect.succeed({ _tag: 'off' as const })),
        Effect.catch(error => Effect.succeed({ _tag: 'failed' as const, detail: failureText(error) })),
      )
      if (picked._tag === 'off') return ok('model', 'models not loaded in this boot')
      if (picked._tag === 'failed')
        return fail(
          'model',
          `models.recommend could not be read: ${picked.detail}`,
          'Run `mao models list`; if that fails too, fix the models plugin config in config.json, then run `mao doctor` again.',
        )
      const usable = picked.view.usable ?? !picked.view.fallback
      if (!usable) return warn('model', 'nothing answers but the offline demo', 'mao setup (adopt a login) or mao accounts adopt')
      return ok('model', picked.view.fallback ? 'a signed-in subscription agent answers turns' : `${picked.view.recommended} answers turns`)
    })

    const healthCheck = Effect.fn('doctor health')(function* () {
      const kernel = yield* Kernel
      const listed = yield* kernel.invoke(healthList, {}).pipe(
        Effect.catchTag('ResolutionError', () => Effect.succeed(undefined)),
        Effect.catchTag('HealthStoreError', error => Effect.succeed({ entries: [], failure: error })),
      )
      if (listed === undefined) return skipped('health', 'observability is off')
      if ('failure' in listed) return warn('health', listed.failure.reason, listed.failure.hint)
      const failing = listed.entries.filter(entry => entry.state === 'failing')
      if (failing.length === 0) return ok('health', 'no background failure recorded')
      const [first] = failing
      return warn(
        'health',
        `${failing.length} background failure(s), newest: ${first?.problem ?? ''}`,
        first?.hint ?? 'Open the health entries with `mao health`.',
      )
    })

    const diskCheck = Effect.fn('doctor disk')(function* (limitMegabytes: number) {
      const size = yield* fs.stat(config.sqlite).pipe(
        Effect.map(file => Number(file.size)),
        Effect.orElseSucceed(() => 0),
      )
      const used = megabytes(size)
      if (used > limitMegabytes)
        return warn('disk', `the database is ${used} MB, over the ${limitMegabytes} MB warning size`, '`mao runs prune` and `mao artifacts prune` shrink it.')
      return ok('disk', `the database is ${used} MB of a ${limitMegabytes} MB warning size`)
    })

    const contributions = [
      contribute(installationDoctor).impl({
        name: 'runtime',
        run: input =>
          Effect.gen(function* () {
            const limit = input.diskWarnMegabytes ?? defaultDiskWarnMegabytes
            const findings = yield* Effect.all([
              homeCheck(),
              databaseCheck(),
              configCheck(),
              pluginsCheck(),
              trustCheck(),
              lkgCheck(),
              accountsCheck(),
              modelCheck(),
              healthCheck(),
              diskCheck(limit),
            ])
            return { worst: worstOf(findings), findings }
          }).pipe(Effect.provideContext(services)),
      }),
    ]
    // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
    return (yield* control.active).builtin.includes('mcp') ? [...contributions, exposures] : contributions
  }),
})
