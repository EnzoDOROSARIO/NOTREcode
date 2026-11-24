import { Kernel } from '@maocode/kernel'
import { Secrets } from '@maocode/models'
import { Clock, Effect, FileSystem, Option, Path, type Duration } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { type CliRunner, CliRunners } from './cli-runner.ts'
import {
  type Account,
  AccountCliFailure,
  AccountExists,
  type AccountKind,
  AccountNotFound,
  type AccountsAddInput,
  type AccountView,
  type AuthStatus,
  type Candidate,
  InvalidAccount,
  localHost,
  type LoginInstructions,
  NoAccountAvailable,
  type Quota,
  type QuotaWindow,
  accountsRank,
  type SelectInput,
  type Selection,
  type Skipped,
} from './contracts.ts'
import { type Driver, drivers, type ProfileEnvironment, shellLine } from './drivers.ts'
import type { AccountState, Store, StoredAccount } from './store.ts'

export interface CliOverride {
  readonly binary: string
  /** Arguments placed before the driver's own (a wrapper script, a fixture). */
  readonly args?: ReadonlyArray<string> | undefined
}

export interface AccountsSettings {
  readonly profilesRoot: string
  readonly strategy: string
  readonly statusTtlMs: number
  readonly quotaTtlMs: number
  readonly exhaustedCooldownMs: number
  readonly probeOnSelect: boolean
  readonly cliTimeout: Duration.Input
  readonly loginTimeout: Duration.Input
  readonly cli: Partial<Record<Exclude<AccountKind, 'api'>, CliOverride>>
}

const kindLabels = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', copilot: 'Copilot', api: 'API key' } satisfies Record<AccountKind, string>
const planKinds: ReadonlySet<QuotaWindow['kind']> = new Set(['session', 'weekly', 'monthly'])

const planWindows = (quota: Pick<Quota, 'windows'>) => quota.windows.filter(window => planKinds.has(window.kind))

const remainingOf = (windows: ReadonlyArray<QuotaWindow>) =>
  windows.length === 0 ? null : Math.max(0, 100 - Math.max(...windows.map(window => window.usedPercent)))

/** The stored quota with a runtime-reported exhaustion folded in; lifts by itself once `exhaustedUntil` passes. */
const effectiveQuota = (state: AccountState, now: number): Quota | null => {
  const until = state.exhaustedUntil !== null && state.exhaustedUntil > now ? state.exhaustedUntil : null
  if (state.quota === null) return null
  const stillSpent = state.quota.exhausted && (state.quota.exhaustedUntil === null || state.quota.exhaustedUntil > now)
  if (until === null && stillSpent) return state.quota
  if (until === null) return { ...state.quota, exhausted: false, exhaustedUntil: null }
  return { ...state.quota, exhausted: true, exhaustedUntil: until, reason: state.exhaustedReason ?? state.quota.reason }
}

export interface AccountsDeps {
  readonly store: Store
  readonly settings: AccountsSettings
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly secrets: Option.Option<Secrets['Service']>
}

/** The account use cases behind the `accounts.*` operations. Each one is called through the kernel by the plugin. */
export const makeAccounts = (deps: AccountsDeps) => {
  const local = CliRunners.local(deps.spawner)
  const runnerFor = (account: Account): CliRunner => (account.host === localHost ? local : CliRunners.fleet(account.host))

  const binaryOf = (driver: Driver) => {
    const override = deps.settings.cli[driver.kind]
    return { binary: override?.binary ?? driver.binary, prefix: override?.args ?? [] }
  }

  const driverOf = (account: Account) => (account.kind === 'api' ? null : drivers[account.kind])

  const environmentOf = (account: Account): ProfileEnvironment =>
    account.kind === 'api' || account.profileDir === null ? {} : drivers[account.kind].environment(account.profileDir)

  const require = (id: string) =>
    Effect.flatMap(deps.store.get(id), found =>
      Option.match(found, {
        onNone: () => Effect.fail(new AccountNotFound({ account: id, hint: 'List the accounts with accounts.list, or add one with accounts.add.' })),
        onSome: stored => Effect.succeed(stored),
      }),
    )

  const cliFailure = (account: Account, message: string, hint: string) => new AccountCliFailure({ account: account.id, kind: account.kind, message, hint })

  const view = (stored: StoredAccount, state: AccountState, now: number): AccountView => ({
    account: stored.account,
    auth: state.auth,
    quota: effectiveQuota(state, now),
  })

  const list = Effect.fn('accounts list')(function* (filter: { readonly kind?: AccountKind; readonly host?: string; readonly enabled?: boolean }) {
    const found = yield* deps.store.list(filter)
    const states = yield* deps.store.states(found.map(stored => stored.account.id))
    const now = yield* Clock.currentTimeMillis
    return found.map(stored =>
      view(stored, states.get(stored.account.id) ?? { auth: null, quota: null, exhaustedUntil: null, exhaustedReason: null, lastUsedAt: null }, now),
    )
  })

  const makePrivateDirectory = (directory: string) =>
    Effect.gen(function* () {
      yield* deps.fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
      // makeDirectory leaves an existing directory's mode alone and honors the umask: set it explicitly.
      yield* deps.fs.chmod(directory, 0o700)
    })

  const add = Effect.fn('accounts add')(function* (input: AccountsAddInput) {
    const kind = input.kind
    const host = input.host ?? localHost
    if (kind === 'api' && (input.secret === undefined || input.provider === undefined))
      return yield* new InvalidAccount({
        message: 'an API-key account needs a secret reference and a provider',
        hint: "Pass secret: 'secret:ENV_VAR_NAME' and provider: 'anthropic' (the models provider prefix the key pays for).",
      })
    if (kind !== 'api' && (input.secret !== undefined || input.provider !== undefined))
      return yield* new InvalidAccount({
        message: `a ${kind} account signs in through its CLI profile and takes no secret or provider`,
        hint: `Drop secret/provider, then run accounts.login; for an API key use kind: 'api'.`,
      })
    if (kind === 'api' && input.profileDir !== undefined)
      return yield* new InvalidAccount({ message: 'an API-key account has no CLI profile', hint: 'Drop profileDir.' })
    if (kind !== 'api' && host !== localHost && input.profileDir === undefined)
      return yield* new InvalidAccount({
        message: `a remote account needs the profile path on worker ${host}`,
        hint: 'Pass profileDir: an absolute path on that worker (created with mode 0700 through fleet.run).',
      })
    const existing = yield* deps.store.list({ kind })
    const id = input.id ?? `${kind}-${existing.length + 1}`
    if (Option.isSome(yield* deps.store.get(id)))
      return yield* new AccountExists({ account: id, hint: 'Pick another id, or remove the existing account with accounts.remove.' })
    const now = yield* Clock.currentTimeMillis
    let profileDir: string | null = null
    let profileOwned = false
    if (kind !== 'api' && host === localHost && input.profileDir !== undefined) {
      if (!(yield* deps.fs.exists(input.profileDir).pipe(Effect.orElseSucceed(() => false))))
        return yield* new InvalidAccount({
          message: `the profile directory ${input.profileDir} does not exist`,
          hint: 'Pass an existing CLI config home to adopt it, or omit profileDir to get a new private one.',
        })
      profileDir = input.profileDir
    }
    if (kind !== 'api' && host === localHost && input.profileDir === undefined) {
      profileDir = deps.path.join(deps.settings.profilesRoot, kind, id)
      profileOwned = true
      const created = makePrivateDirectory(deps.settings.profilesRoot).pipe(
        Effect.andThen(makePrivateDirectory(deps.path.join(deps.settings.profilesRoot, kind))),
        Effect.andThen(makePrivateDirectory(profileDir)),
      )
      yield* created.pipe(
        Effect.mapError(
          () =>
            new InvalidAccount({
              message: `could not create the private profile directory under ${deps.settings.profilesRoot}`,
              hint: 'Check that the profiles root is writable, or set the plugin option profilesRoot.',
            }),
        ),
      )
    }
    if (kind !== 'api' && host !== localHost && input.profileDir !== undefined) {
      profileDir = input.profileDir
      profileOwned = true
      const made = yield* CliRunners.fleet(host)
        .run({ binary: 'mkdir', args: ['-p', '-m', '700', profileDir], environment: {}, timeout: deps.settings.cliTimeout })
        .pipe(Effect.mapError(error => new InvalidAccount({ message: error.message, hint: error.hint })))
      if (made.exitCode !== 0)
        return yield* new InvalidAccount({ message: `could not create ${profileDir} on worker ${host}`, hint: 'Check the path is writable on that worker.' })
    }
    const account: Account = {
      id,
      kind,
      displayName: input.displayName ?? `${kindLabels[kind]} ${existing.length + 1}`,
      host,
      profileDir,
      secret: input.secret ?? null,
      provider: input.provider ?? null,
      enabled: input.enabled ?? true,
      priority: input.priority ?? 0,
      labels: input.labels ?? [],
      allowExtraUsage: input.allowExtraUsage ?? false,
      createdAt: now,
    }
    yield* deps.store.insert({ account, profileOwned })
    return account
  })

  const status = Effect.fn('accounts status')(function* (id: string) {
    const stored = yield* require(id)
    const account = stored.account
    const checkedAt = yield* Clock.currentTimeMillis
    const recorded = (reading: Omit<AuthStatus, 'account' | 'checkedAt'>) =>
      Effect.as(deps.store.saveAuth({ account: account.id, checkedAt, ...reading }), { account: account.id, checkedAt, ...reading })
    const driver = driverOf(account)
    if (driver === null) {
      if (account.secret === null)
        return yield* recorded({ state: 'unauthenticated', method: null, detail: 'the account has no secret reference; re-add it with secret: secret:ALIAS' })
      if (Option.isNone(deps.secrets))
        return yield* recorded({
          state: 'unknown',
          method: 'api-key',
          detail: 'no Secrets service is provided; provide envSecrets (or another Secrets layer) at the entry point',
        })
      const resolved = yield* Effect.result(deps.secrets.value.resolve(account.secret))
      return yield* recorded(
        resolved._tag === 'Success'
          ? { state: 'authenticated', method: 'api-key', detail: `${account.secret} resolves` }
          : { state: 'unauthenticated', method: 'api-key', detail: resolved.failure.message },
      )
    }
    if (driver.status === null) return yield* recorded({ state: 'unknown', method: null, detail: driver.statusUnknown })
    const { binary, prefix } = binaryOf(driver)
    const output = yield* runnerFor(account)
      .run({ binary, args: [...prefix, ...driver.status.args], environment: environmentOf(account), cwd: cwdOf(account), timeout: deps.settings.cliTimeout })
      .pipe(Effect.mapError(error => cliFailure(account, error.message, error.hint)))
    return yield* recorded(driver.status.parse(output))
  })

  const cwdOf = (account: Account) => (account.host === localHost && account.profileDir !== null ? account.profileDir : undefined)

  const quotaFrom = (
    account: Account,
    reading: { readonly windows: ReadonlyArray<QuotaWindow>; readonly extraUsage: Quota['extraUsage'] },
    now: number,
    cooldown: number,
  ): Quota => {
    const plan = planWindows(reading)
    const spent = plan.filter(window => window.usedPercent >= 100)
    const billable = account.allowExtraUsage && reading.extraUsage?.enabled === true
    const exhausted = spent.length > 0 && !billable
    const resets = spent.flatMap(window => (window.resetsAt === null ? [] : [window.resetsAt]))
    return {
      account: account.id,
      state: 'known',
      windows: reading.windows,
      extraUsage: reading.extraUsage,
      exhausted,
      exhaustedUntil: exhausted ? (resets.length === spent.length ? Math.max(...resets) : now + cooldown) : null,
      remainingPercent: remainingOf(plan),
      reason: exhausted ? `plan spent: ${spent.map(window => window.label).join(', ')}` : null,
      checkedAt: now,
    }
  }

  const unknownQuota = (account: Account, reason: string, now: number): Quota => ({
    account: account.id,
    state: 'unknown',
    windows: [],
    extraUsage: null,
    exhausted: false,
    exhaustedUntil: null,
    remainingPercent: null,
    reason,
    checkedAt: now,
  })

  const quota = Effect.fn('accounts quota')(function* (id: string) {
    const stored = yield* require(id)
    const account = stored.account
    const now = yield* Clock.currentTimeMillis
    const driver = driverOf(account)
    const save = (value: Quota) =>
      Effect.gen(function* () {
        yield* deps.store.saveQuota(value)
        return effectiveQuota({ ...(yield* deps.store.state(account.id)), quota: value }, now) ?? value
      })
    if (driver === null) return yield* save(unknownQuota(account, 'API keys have no plan windows; spend shows in usage.report.', now))
    if (driver.quota === null) return yield* save(unknownQuota(account, driver.quotaUnknown, now))
    if (account.host !== localHost)
      return yield* save(unknownQuota(account, `quota reads keep the CLI's stdin open, which fleet.run on worker ${account.host} cannot do yet`, now))
    const { binary, prefix } = binaryOf(driver)
    const output = yield* local
      .run({
        binary,
        args: [...prefix, ...driver.quota.args],
        environment: environmentOf(account),
        cwd: cwdOf(account),
        stdin: driver.quota.stdin,
        done: driver.quota.done,
        timeout: deps.settings.cliTimeout,
      })
      .pipe(Effect.mapError(error => cliFailure(account, error.message, error.hint)))
    const reading = driver.quota.parse(output.stdout)
    if (Option.isNone(reading))
      return yield* cliFailure(
        account,
        `${binary} gave no usage reply (exit ${output.exitCode ?? 'none'})`,
        `Check the account is signed in (accounts.status) and that ${binary} is recent enough to answer usage reads.`,
      )
    if (reading.value.unavailable !== null) return yield* save(unknownQuota(account, reading.value.unavailable, now))
    const value = quotaFrom(account, reading.value, now, deps.settings.exhaustedCooldownMs)
    if (value.exhausted) yield* deps.store.markExhausted(account.id, value.exhaustedUntil, value.reason)
    return yield* save(value)
  })

  const setEnabled = (enabled: boolean) =>
    Effect.fn(enabled ? 'accounts enable' : 'accounts disable')(function* (id: string) {
      const stored = yield* require(id)
      yield* deps.store.setEnabled(id, enabled)
      return { ...stored.account, enabled }
    })

  const remove = Effect.fn('accounts remove')(function* (input: { readonly account: string; readonly deleteProfile?: boolean }) {
    const stored = yield* require(input.account)
    yield* deps.store.remove(stored.account.id)
    const directory = stored.account.profileDir
    const deletable = input.deleteProfile === true && stored.profileOwned && stored.account.host === localHost && directory !== null
    if (!deletable) return { account: stored.account.id, profileDeleted: false }
    yield* deps.fs
      .remove(directory, { recursive: true })
      .pipe(
        Effect.mapError(
          () =>
            new InvalidAccount({ message: `the account is removed but its profile ${directory} could not be deleted`, hint: 'Delete the directory by hand.' }),
        ),
      )
    return { account: stored.account.id, profileDeleted: true }
  })

  /**
   * A provider refused the account. Quota: skipped until the fullest plan window resets (else the cool-down). Auth:
   * recorded as signed out, so routing skips it until accounts.status sees it signed in again.
   */
  const markRefused = Effect.fn('accounts mark refused')(function* (input: {
    readonly account: string
    readonly refusal: 'quota' | 'auth'
    readonly message: string
    readonly until?: number
  }) {
    const stored = yield* require(input.account)
    const now = yield* Clock.currentTimeMillis
    if (input.refusal === 'auth') {
      yield* deps.store.saveAuth({
        account: stored.account.id,
        state: 'unauthenticated',
        method: null,
        detail: `refused by the provider: ${input.message}; run accounts.login`,
        checkedAt: now,
      })
    } else {
      const state = yield* deps.store.state(stored.account.id)
      const nextReset = [...(state.quota?.windows ?? [])]
        .filter(window => planKinds.has(window.kind) && window.resetsAt !== null && window.resetsAt > now)
        .sort((left, right) => right.usedPercent - left.usedPercent)[0]?.resetsAt
      const until = input.until ?? nextReset ?? now + deps.settings.exhaustedCooldownMs
      yield* deps.store.markExhausted(stored.account.id, until, input.message)
      if (state.quota === null) yield* deps.store.saveQuota(unknownQuota(stored.account, input.message, now))
    }
    return view(stored, yield* deps.store.state(stored.account.id), now)
  })

  const login = Effect.fn('accounts login')(function* (input: { readonly account: string; readonly mode?: 'instructions' | 'interactive' }) {
    const stored = yield* require(input.account)
    const account = stored.account
    const driver = driverOf(account)
    if (driver === null) {
      const alias = (account.secret ?? 'secret:API_KEY').slice('secret:'.length)
      const result: LoginInstructions = {
        account: account.id,
        host: account.host,
        command: [],
        environment: {},
        shell: `export ${alias}=…`,
        instructions: `Set ${alias} in the environment of the maocode server (never in a config file), restart it, then check with accounts.status.`,
        status: null,
      }
      return result
    }
    const { binary, prefix } = binaryOf(driver)
    const environment = environmentOf(account)
    const command = [binary, ...prefix, ...driver.login]
    const shown = Object.fromEntries(Object.entries(environment).flatMap(([name, value]) => (value === null ? [] : [[name, value]])))
    const where = account.host === localHost ? 'on this machine' : `on worker ${account.host}`
    const base: LoginInstructions = {
      account: account.id,
      host: account.host,
      command,
      environment: shown,
      shell: shellLine({ environment, command }),
      instructions: `Run this ${where}, finish the sign-in, then check with accounts.status. ${driver.loginNote}`,
      status: null,
    }
    if (input.mode !== 'interactive') return base
    if (account.host !== localHost)
      return yield* new InvalidAccount({
        message: 'interactive login runs only on this machine',
        hint: `Use mode: 'instructions' and run the command on worker ${account.host}.`,
      })
    const exitCode = yield* CliRunners.interactive(deps.spawner, {
      binary,
      args: [...prefix, ...driver.login],
      environment,
      cwd: cwdOf(account),
      timeout: deps.settings.loginTimeout,
    }).pipe(Effect.mapError(error => cliFailure(account, error.message, error.hint)))
    const checked = yield* status(account.id)
    if (Option.isNone(exitCode)) return { ...base, status: checked, instructions: `The sign-in did not finish in time. ${base.instructions}` }
    return { ...base, status: checked }
  })

  const stale = (checkedAt: number | undefined, ttl: number, now: number) => checkedAt === undefined || now - checkedAt >= ttl

  const select = Effect.fn('accounts select')(function* (input: SelectInput) {
    const kernel = yield* Kernel
    const strategy = input.strategy ?? deps.settings.strategy
    const host = input.host ?? localHost
    const exclude = new Set(input.exclude ?? [])
    const all = yield* deps.store.list({ kind: input.kind, host })
    const skipped: Array<Skipped> = []
    const considered: Array<StoredAccount> = []
    for (const stored of all) {
      const account = stored.account
      if (input.provider !== undefined && account.provider !== input.provider) continue
      if ((input.labels ?? []).some(label => !account.labels.includes(label))) continue
      if (exclude.has(account.id)) skipped.push({ account: account.id, reason: 'already tried for this request' })
      else if (!account.enabled) skipped.push({ account: account.id, reason: 'disabled; enable it with accounts.enable' })
      else considered.push(stored)
    }
    const now = yield* Clock.currentTimeMillis
    if (deps.settings.probeOnSelect) {
      yield* Effect.forEach(
        considered,
        stored =>
          Effect.gen(function* () {
            const state = yield* deps.store.state(stored.account.id)
            if (stale(state.auth?.checkedAt, deps.settings.statusTtlMs, now)) yield* Effect.ignore(status(stored.account.id))
            const driver = driverOf(stored.account)
            if (driver?.quota !== null && driver !== null && stale(state.quota?.checkedAt, deps.settings.quotaTtlMs, now))
              yield* Effect.ignore(quota(stored.account.id))
          }),
        { concurrency: 4, discard: true },
      )
    }
    const states = yield* deps.store.states(considered.map(stored => stored.account.id))
    const candidates: Array<Candidate> = []
    for (const stored of considered) {
      const state = states.get(stored.account.id)
      if (state === undefined) continue
      if (state.auth?.state === 'unauthenticated') {
        skipped.push({ account: stored.account.id, reason: `signed out: ${state.auth.detail}` })
        continue
      }
      const effective = effectiveQuota(state, now)
      const exhaustedUntil = state.exhaustedUntil !== null && state.exhaustedUntil > now ? state.exhaustedUntil : null
      if (effective?.exhausted === true || exhaustedUntil !== null) {
        const until = effective?.exhaustedUntil ?? exhaustedUntil
        skipped.push({
          account: stored.account.id,
          reason: `quota exhausted${until === null ? '' : ` until ${new Date(until).toISOString()}`}${effective?.reason ? ` (${effective.reason})` : ''}`,
        })
        continue
      }
      candidates.push({ account: stored.account, remainingPercent: effective?.remainingPercent ?? null, lastUsedAt: state.lastUsedAt })
    }
    if (candidates.length === 0)
      return yield* new NoAccountAvailable({
        kind: input.kind,
        skipped,
        hint:
          all.length === 0
            ? `Add a ${input.kind} account with accounts.add${host === localHost ? '' : ` on host ${host}`}.`
            : 'Sign the skipped accounts in (accounts.login), enable one (accounts.enable), wait for a reset, or add another account.',
      })
    const ranked = yield* kernel.invoke(accountsRank, { strategy, kind: input.kind, thread: input.thread ?? null, candidates }).pipe(
      Effect.catchTag('ResolutionError', () =>
        Effect.fail(
          new InvalidAccount({
            message: `no routing strategy named ${strategy}`,
            hint: 'Use priority, most-remaining, round-robin or sticky, or load the plugin that contributes that strategy to accounts.rank.',
          }),
        ),
      ),
    )
    const known = new Set(candidates.map(candidate => candidate.account.id))
    const order = [...new Set([...ranked.filter(id => known.has(id)), ...candidates.map(candidate => candidate.account.id)])]
    const chosen = candidates.find(candidate => candidate.account.id === order[0])
    if (chosen === undefined)
      return yield* new NoAccountAvailable({ kind: input.kind, skipped, hint: 'The strategy returned no account; use another strategy.' })
    yield* deps.store.touch(chosen.account.id, now)
    if (input.thread !== undefined) yield* deps.store.stick(input.thread, input.kind, chosen.account.id)
    yield* Effect.annotateCurrentSpan({ 'account.id': chosen.account.id, 'account.kind': input.kind, strategy, 'candidates.count': candidates.length })
    const selection: Selection = { account: chosen.account, strategy, alternatives: order.slice(1), skipped }
    return selection
  })

  return { list, add, status, quota, setEnabled, remove, markRefused, login, select, environmentOf }
}

export type Accounts = ReturnType<typeof makeAccounts>
