import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Millis = Count.annotate({ description: 'Epoch milliseconds, from the Effect Clock.' })
const Percent = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }))

/** A subscription CLI (`claude`, `codex`, `opencode`, `copilot`, `vibe`) or an API key (`api`). */
export const accountKinds = ['claude', 'codex', 'opencode', 'copilot', 'vibe', 'api'] as const
export const AccountKind = Schema.Literals(accountKinds)
export type AccountKind = typeof AccountKind.Type

export const AccountId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/))
export type AccountId = typeof AccountId.Type

/** `local`, or the id of a fleet worker the account's CLI profile lives on. */
export const localHost = 'local'
const AccountHost = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/))

const SecretReference = Schema.String.check(Schema.isPattern(/^secret:[A-Za-z_][A-Za-z0-9_]*$/))
const Label = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/))

export const Account = Schema.Struct({
  id: AccountId,
  kind: AccountKind,
  displayName: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(120)),
  host: AccountHost,
  /** The CLI's own config home for this account (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, XDG dirs, `COPILOT_HOME`, `VIBE_HOME`). Null for API keys. */
  profileDir: Schema.NullOr(Schema.String),
  /** API-key accounts: a `secret:ALIAS` reference, resolved server-side on use. Never the key. */
  secret: Schema.NullOr(SecretReference),
  /** API-key accounts: the `models` provider prefix the key pays for (`anthropic`, `openai`, `deepseek`, …). */
  provider: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  /** Lower runs first under the `priority` strategy and breaks ties under the others. */
  priority: Schema.Int,
  labels: Schema.Array(Label),
  /**
   * maocode's own routing policy, not a provider toggle: when false (the default) an account whose plan window is spent
   * counts as exhausted even if the provider would bill extra usage.
   */
  allowExtraUsage: Schema.Boolean,
  createdAt: Millis,
})
export type Account = typeof Account.Type

export const AuthState = Schema.Literals(['authenticated', 'unauthenticated', 'unknown'])
export type AuthState = typeof AuthState.Type

export const AuthStatus = Schema.Struct({
  account: AccountId,
  state: AuthState,
  /** What the CLI reported as the login method (`claude.ai`, `chatgpt`, `api-key`, …); never a credential. */
  method: Schema.NullOr(Schema.String),
  /** Why, in words, with the next step when it is not authenticated. */
  detail: Schema.String,
  checkedAt: Millis,
})
export type AuthStatus = typeof AuthStatus.Type

export const QuotaWindow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** `model` windows (a weekly Opus allowance, …) never make the whole account exhausted. */
  kind: Schema.Literals(['session', 'weekly', 'monthly', 'model', 'other']),
  usedPercent: Percent,
  resetsAt: Schema.NullOr(Millis),
  windowMinutes: Schema.NullOr(Count),
  used: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number),
  currency: Schema.optionalKey(Schema.String),
})
export type QuotaWindow = typeof QuotaWindow.Type

/** Pay-as-you-go spend beyond the plan, as the provider reports it. Read-only: maocode never toggles it. */
export const ExtraUsage = Schema.Struct({
  enabled: Schema.Boolean,
  usedPercent: Schema.NullOr(Percent),
  used: Schema.NullOr(Schema.Number),
  monthlyLimit: Schema.NullOr(Schema.Number),
  currency: Schema.NullOr(Schema.String),
})
export type ExtraUsage = typeof ExtraUsage.Type

export const Quota = Schema.Struct({
  account: AccountId,
  /** `unreported`: the signed-in CLI has no quota read. `unknown`: the plugin could not obtain a trustworthy reading. */
  state: Schema.Literals(['known', 'unreported', 'unknown']),
  windows: Schema.Array(QuotaWindow),
  extraUsage: Schema.NullOr(ExtraUsage),
  /** The plan is spent (or a runtime reported a quota error) and routing skips the account until `exhaustedUntil`. */
  exhausted: Schema.Boolean,
  exhaustedUntil: Schema.NullOr(Millis),
  /** Least remaining percent over the plan windows; null when no amount was read. */
  remainingPercent: Schema.NullOr(Percent),
  reason: Schema.NullOr(Schema.String),
  checkedAt: Millis,
})
export type Quota = typeof Quota.Type

export const AccountView = Schema.Struct({
  account: Account,
  /** The last status check, or null before the first one. */
  auth: Schema.NullOr(AuthStatus),
  /** The last quota read, or null before the first one. */
  quota: Schema.NullOr(Quota),
})
export type AccountView = typeof AccountView.Type

export class AccountNotFound extends Schema.TaggedError<AccountNotFound>()('AccountNotFound', {
  account: Schema.String,
  hint: Schema.String,
}) {}

export class AccountExists extends Schema.TaggedError<AccountExists>()('AccountExists', {
  account: Schema.String,
  hint: Schema.String,
}) {}

export class InvalidAccount extends Schema.TaggedError<InvalidAccount>()('InvalidAccount', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A CLI could not be run or answered in a shape we do not know. Never carries its stdout (it may hold account details). */
export class AccountCliFailure extends Schema.TaggedError<AccountCliFailure>()('AccountCliFailure', {
  account: Schema.String,
  kind: AccountKind,
  message: Schema.String,
  hint: Schema.String,
  /** The CLI ran out of the probe's bound instead of answering: a reading reports `unknown` rather than failing. */
  timedOut: Schema.optionalKey(Schema.Boolean),
}) {}

export class AccountStoreFailure extends Schema.TaggedError<AccountStoreFailure>()('AccountStoreFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const Skipped = Schema.Struct({ account: AccountId, reason: Schema.String })
export type Skipped = typeof Skipped.Type

export class NoAccountAvailable extends Schema.TaggedError<NoAccountAvailable>()('NoAccountAvailable', {
  kind: AccountKind,
  skipped: Schema.Array(Skipped),
  hint: Schema.String,
}) {}

export const AccountsError = Schema.Union([AccountNotFound, AccountExists, InvalidAccount, AccountCliFailure, AccountStoreFailure, NoAccountAvailable])

const AccountRef = Schema.Struct({
  account: AccountId.annotate({ description: 'The account id, as `mao accounts list` prints it.' }),
})

export const accountsList = defineOperation({
  id: 'accounts.list',
  kind: 'query',
  description: 'AI accounts (subscription CLIs and API keys), with their last known auth status and quota. Reads only stored state; no CLI runs.',
  input: Schema.Struct({ kind: Schema.optionalKey(AccountKind), host: Schema.optionalKey(AccountHost), enabled: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Array(AccountView),
  error: AccountsError,
})

export const AccountsAddInput = Schema.Struct({
  id: Schema.optionalKey(AccountId).annotate({
    description: 'The account id to create: lower-case letters, digits and dashes, as `mao accounts list` prints existing ones; omitted, it is `<kind>-<n>`.',
  }),
  kind: AccountKind,
  displayName: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(120))),
  host: Schema.optionalKey(AccountHost),
  profileDir: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\//))).annotate({
    description:
      'An existing CLI profile to adopt, as an absolute path left as is (e.g. /home/me/.claude); omitted makes a private 0700 directory under the profiles root.',
  }),
  secret: Schema.optionalKey(SecretReference),
  provider: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/))),
  priority: Schema.optionalKey(Schema.Int),
  labels: Schema.optionalKey(Schema.Array(Label)),
  allowExtraUsage: Schema.optionalKey(Schema.Boolean),
  enabled: Schema.optionalKey(Schema.Boolean),
})
export type AccountsAddInput = typeof AccountsAddInput.Type

export const accountsAdd = defineOperation({
  id: 'accounts.add',
  kind: 'mutation',
  description:
    'Adds an AI account. Subscription kinds get an isolated CLI profile directory (mode 0700); API keys store only a secret:ALIAS reference. Does not sign in: call accounts.login next. Runs only when the user asked.',
  input: AccountsAddInput,
  output: Account,
  error: AccountsError,
})

export const LoginInstructions = Schema.Struct({
  account: AccountId,
  host: AccountHost,
  /** The official CLI command, argv form. Empty for API keys. */
  command: Schema.Array(Schema.String),
  /** Variables that select this account's profile. Paths only, never credentials. */
  environment: Schema.Record(Schema.String, Schema.String),
  /** One copyable shell line (`CLAUDE_CONFIG_DIR='…' claude auth login`). */
  shell: Schema.String,
  /** What to do, in words. */
  instructions: Schema.String,
  /** Set when `interactive` ran the CLI: the status checked right after it exited. */
  status: Schema.NullOr(AuthStatus),
})
export type LoginInstructions = typeof LoginInstructions.Type

export const accountsLogin = defineOperation({
  id: 'accounts.login',
  kind: 'mutation',
  description:
    "Signs an account in through its provider's official CLI, inside the account's own profile. `instructions` (default) returns the command and environment to run; `interactive` runs it attached to this process's terminal and then checks the status. maocode never sees or stores the resulting tokens. Runs only when the user asked.",
  input: Schema.Struct({ account: AccountId, mode: Schema.optionalKey(Schema.Literals(['instructions', 'interactive'])) }),
  output: LoginInstructions,
  error: AccountsError,
})

export const accountsStatus = defineOperation({
  id: 'accounts.status',
  kind: 'query',
  description:
    "Checks whether an account is signed in by asking its official CLI (`claude auth status`, `codex login status`, `opencode auth list`), or whether an API key's secret resolves. Bounded: a CLI that does not answer within the plugin's probeTimeoutMs (default 5 s) answers `unknown` with the command to run by hand. Records the result. Never reads token files.",
  input: AccountRef,
  output: AuthStatus,
  error: AccountsError,
})

/** One model an account may run, as its official CLI spells it (`opencode-go/kimi-k2-0905`, `opencode/deepseek-v4.1-flash-free`). */
export const AccountModel = Schema.Struct({
  id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(160)),
  /** The agent the identifier runs on, from the account's own kind, so a picker groups rows per CLI. */
  agent: Schema.Literal('opencode'),
})
export type AccountModel = typeof AccountModel.Type

export const accountsModels = defineOperation({
  id: 'accounts.models',
  kind: 'query',
  description:
    "The models one enabled account may run, as its official CLI names them: OpenCode's `models --standalone` inside that account's own profile, so the OpenCode Go and free identifiers that profile is entitled to come back and no other profile's do. Bounded, sorted and unique. A listing the CLI cannot answer is a refusal with the command to run by hand, never an empty catalogue. Starts that CLI (it spends no tokens) only for a person at this machine or a caller granted accounts.models.",
  input: AccountRef,
  output: Schema.Array(AccountModel),
  error: AccountsError,
})

export const accountsQuota = defineOperation({
  id: 'accounts.quota',
  kind: 'query',
  description:
    'Reads and records usage windows through the official CLI where available. A signed-in Vibe CLI profile reports unreported quota; a read that fails or times out stays unknown. For a Mistral API-key account, reads API credit and Vibe & Studio from Mistral billing. Spends no tokens.',
  input: AccountRef,
  output: Quota,
  error: AccountsError,
})

export const accountsEnable = defineOperation({
  id: 'accounts.enable',
  kind: 'mutation',
  description: 'Lets routing use an account again. Does not sign in or start work. Runs only when the user asked.',
  input: AccountRef,
  output: Account,
  error: AccountsError,
})

export const accountsDisable = defineOperation({
  id: 'accounts.disable',
  kind: 'mutation',
  description: 'Stops routing to an account; its profile, login and quota history stay. Reverse with accounts.enable. Runs only when the user asked.',
  input: AccountRef,
  output: Account,
  error: AccountsError,
})

export const accountsRemove = defineOperation({
  id: 'accounts.remove',
  kind: 'mutation',
  description:
    'Forgets an account. Destructive: requires confirm: true. `deleteProfile: true` also deletes a profile directory maocode created (never an adopted one), which signs that CLI profile out for good. Runs only when the user asked.',
  input: Schema.Struct({ account: AccountId, confirm: Schema.Literal(true), deleteProfile: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({ account: AccountId, profileDeleted: Schema.Boolean }),
  error: AccountsError,
})

export const Refusal = Schema.Literals(['quota', 'auth'])

export const accountsMarkRefused = defineOperation({
  id: 'accounts.markRefused',
  kind: 'mutation',
  description:
    'Records that a provider refused an account, so routing skips it. `quota`: until `until` (default: the reset of its fullest plan window, else the configured cool-down). `auth`: until a status check (accounts.status) sees it signed in. Runs only when a runtime reports a refusal or the user asked.',
  input: Schema.Struct({
    account: AccountId,
    refusal: Refusal,
    message: Schema.String.check(Schema.isMaxLength(500)),
    until: Schema.optionalKey(Millis),
  }),
  output: AccountView,
  error: AccountsError,
})

/**
 * A window as a CLI names it on its turn stream (`five_hour`, `seven_day`, …): percent used when it said, the reset, and
 * whether it still admits work. The same shape as agent-runtimes' `ExternalRateLimitWindow`, so contracts stay importable
 * without the runtime.
 */
export const ObservedWindow = Schema.Struct({
  id: Schema.String,
  usedPercent: Schema.NullOr(Percent),
  resetsAt: Schema.NullOr(Millis),
  status: Schema.Literals(['allowed', 'warning', 'rejected']),
})
export type ObservedWindow = typeof ObservedWindow.Type

export const accountsObserveRateLimits = defineOperation({
  id: 'accounts.observeRateLimits',
  kind: 'mutation',
  description:
    "Records rate-limit windows an account's CLI reported on its own during a turn (Claude Code's rate_limit_event) as a fresh quota reading: merged into the last one, a rejected plan window exhausts the account until its reset, an admitted turn lifts a runtime exhaustion. Starts no process, spends no tokens. Runs only when a runtime reports a reading or the user asked.",
  input: Schema.Struct({ account: AccountId, windows: Schema.Array(ObservedWindow) }),
  output: Quota,
  error: AccountsError,
})

export const accountsRefresh = defineOperation({
  id: 'accounts.refresh',
  kind: 'query',
  description:
    'Re-reads auth status and quota through the official CLIs for enabled accounts whose reading is stale (older than the TTL, or a plan window has reset since), concurrently and at most one read per account at a time; fresh and exhausted ones run nothing. Spends no tokens. Returns the accounts with their readings.',
  input: Schema.Struct({ kind: Schema.optionalKey(AccountKind), host: Schema.optionalKey(AccountHost) }),
  output: Schema.Array(AccountView),
  error: AccountsError,
})

export const Candidate = Schema.Struct({
  account: Account,
  remainingPercent: Schema.NullOr(Percent),
  lastUsedAt: Schema.NullOr(Millis),
})
export type Candidate = typeof Candidate.Type

export const RankInput = Schema.Struct({
  strategy: Schema.String,
  kind: AccountKind,
  thread: Schema.NullOr(Schema.String),
  candidates: Schema.Array(Candidate),
})

export const accountsRank = defineOperation({
  id: 'accounts.rank',
  kind: 'query',
  description:
    'Orders usable accounts for one strategy (matched by name): priority, most-remaining, round-robin, sticky. Plugins add strategies with an impl matched on their name.',
  input: RankInput,
  output: Schema.Array(AccountId),
  error: AccountStoreFailure,
  matchKey: input => input.strategy,
})

export const SelectInput = Schema.Struct({
  kind: AccountKind,
  /** API keys: the models provider prefix. */
  provider: Schema.optionalKey(Schema.String),
  /** Defaults to `local`: CLIs that run in this process need a local profile. */
  host: Schema.optionalKey(AccountHost),
  /** Sticky routing and round-robin bookkeeping are per thread. */
  thread: Schema.optionalKey(Schema.String),
  /** Defaults to the plugin's `strategy` option. */
  strategy: Schema.optionalKey(Schema.String),
  /** Accounts that already failed this request. */
  exclude: Schema.optionalKey(Schema.Array(AccountId)),
  /** Only accounts carrying every label. */
  labels: Schema.optionalKey(Schema.Array(Label)),
})
export type SelectInput = typeof SelectInput.Type

export const Selection = Schema.Struct({
  account: Account,
  strategy: Schema.String,
  /** The other usable accounts, in order: what a quota fallback tries next. */
  alternatives: Schema.Array(AccountId),
  skipped: Schema.Array(Skipped),
})
export type Selection = typeof Selection.Type

export const accountsSelect = defineOperation({
  id: 'accounts.select',
  kind: 'query',
  description:
    'Picks the account a turn or model call runs as: skips disabled, signed-out and exhausted accounts, then orders the rest with a strategy. Uses recorded status and quota; with probeOnSelect (default), stale readings are re-read through the CLIs first, waiting at most the configured deadline before falling back to the recorded ones.',
  input: SelectInput,
  output: Selection,
  error: AccountsError,
})

export const DetectedLogin = Schema.Struct({
  kind: Schema.Literals(['claude', 'codex', 'opencode', 'copilot', 'vibe']),
  /** The CLI's default profile directory (or what was found instead of it). */
  profileDir: Schema.String,
  /** False when what was found cannot back an account (the `gh copilot` extension). */
  adoptable: Schema.Boolean,
  /** The account already using this profile, or null. */
  account: Schema.NullOr(AccountId),
  hint: Schema.String,
})
export type DetectedLogin = typeof DetectedLogin.Type

export const Detection = Schema.Struct({
  logins: Schema.Array(DetectedLogin),
  /** Adoptable logins no account uses yet. */
  pending: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** Logins an account already uses. */
  adopted: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** No login is waiting to be adopted. */
  settled: Schema.Boolean,
})

export const accountsDetect = defineOperation({
  id: 'accounts.detect',
  kind: 'query',
  description:
    "The official CLI logins already on this machine (Claude Code's ~/.claude, Codex's ~/.codex, OpenCode's data directory, the Copilot CLI's ~/.copilot, Mistral Vibe's ~/.vibe) and whether an account uses each. Checks that the directories exist; never opens a file in them, so no token is read.",
  input: Schema.Struct({}),
  output: Detection,
  error: AccountsError,
})

export const accountsAdopt = defineOperation({
  id: 'accounts.adopt',
  kind: 'mutation',
  description:
    "Adds an account for each detected CLI login no account uses yet (all, or `kinds`), on the CLI's own default profile: maocode runs the official CLI as it already is, never copies or reads its tokens, and never deletes that profile. Remove one with accounts.remove. Runs only when the user asked.",
  input: Schema.Struct({ kinds: Schema.optionalKey(Schema.Array(Schema.Literals(['claude', 'codex', 'opencode', 'copilot', 'vibe']))) }),
  output: Schema.Struct({ adopted: Schema.Array(Account), skipped: Schema.Array(Schema.Struct({ profileDir: Schema.String, reason: Schema.String })) }),
  error: AccountsError,
})

/** One account a user profile declares, by reference only: an official CLI login, or a `secret:ALIAS` API key. */
export const DeclaredAccount = Schema.Struct({
  /** `claude`, `codex`, `opencode`, `copilot` (an official CLI) or `api` (an API key). */
  provider: Schema.String,
  /** The account id the declaration asks for. Kept as a plain string: a bad id is reported, not rejected at the boundary. */
  name: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(120)),
  secret: Schema.optionalKey(SecretReference),
  note: Schema.optionalKey(Schema.String),
})
export type DeclaredAccount = typeof DeclaredAccount.Type

/** A declaration ai-accounts cannot turn into an account itself, with the exact command that does. */
export const ManualAccount = Schema.Struct({
  account: Schema.String,
  command: Schema.String,
  reason: Schema.String,
})
export type ManualAccount = typeof ManualAccount.Type

export const DeclareResult = Schema.Struct({
  /** Accounts this call created (or adopted), already in accounts.list. */
  created: Schema.Array(Account),
  /** Declarations the store already had. */
  present: Schema.Array(Schema.String),
  /** Declarations that need a person: an API key's models provider cannot be read from a profile, a bad id, an unknown provider. */
  manual: Schema.Array(ManualAccount),
})
export type DeclareResult = typeof DeclareResult.Type

export const accountsDeclare = defineOperation({
  id: 'accounts.declare',
  kind: 'mutation',
  description:
    "Creates the accounts the active user profile declares, with the ids it names: a declaration matching an unused official CLI login adopts it on the CLI's own profile, and one with none gets its own profile directory (0700) to sign in to. Never reads a token. `declarations` defaults to the active profile's `accounts` block. Runs only when the user asked.",
  input: Schema.Struct({ declarations: Schema.optionalKey(Schema.Array(DeclaredAccount)) }),
  output: DeclareResult,
  error: AccountsError,
})

/**
 * Which threads each account is working for right now (DSH's "N threads working"): the thread runs still going, each
 * under the account the thread was last routed to (`accounts.select` records it per thread and kind). An account with
 * none is left out.
 */
export const accountsWorking = defineOperation({
  id: 'accounts.working',
  kind: 'query',
  description:
    'The threads each account works for now: every thread with a run still going (queued, running, waiting or parked), under the account its last turn was routed to. Read-only; spends nothing.',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ account: AccountId, threads: Schema.Array(Schema.String) })),
  error: AccountsError,
})

/** The accounts a thread's turns were last routed to, one per kind (DSH's \"In use by this thread\"). */
export const accountsThread = defineOperation({
  id: 'accounts.thread',
  kind: 'query',
  description: 'The account each kind of turn on `thread` was last routed to (accounts.select with that thread). Read-only; spends nothing.',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({ accounts: Schema.Array(Schema.Struct({ kind: AccountKind, account: AccountId, pinned: Schema.Boolean })) }),
  error: AccountsError,
})

/**
 * DSH's "Use this account for this thread": the account's kind of turns on `thread` run as it under every routing
 * strategy while it is enabled, signed in and unspent (another account stands in meanwhile, and the choice holds).
 * `release` gives the choice back to routing.
 */
export const accountsUseForThread = defineOperation({
  id: 'accounts.useForThread',
  kind: 'mutation',
  description:
    'Makes `account` the one its kind of turns on `thread` run as, under every routing strategy while it is usable; `release: true` with the same account lets routing choose again. Runs only when the user asked.',
  input: Schema.Struct({ thread: Schema.String, account: AccountId, release: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({ thread: Schema.String, kind: AccountKind, account: AccountId, pinned: Schema.Boolean }),
  error: AccountsError,
})

export const accountsUpdate = defineOperation({
  id: 'accounts.update',
  kind: 'mutation',
  description:
    "Renames an account (`displayName`) or changes whether routing may bill the provider's extra usage once its plan is spent (`allowExtraUsage`). Reverse by calling it again with the old value. Runs only when the user asked.",
  input: Schema.Struct({
    account: AccountId,
    displayName: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(120))),
    allowExtraUsage: Schema.optionalKey(Schema.Boolean),
  }),
  output: Account,
  error: AccountsError,
})

export const accountsMove = defineOperation({
  id: 'accounts.move',
  kind: 'mutation',
  description:
    'Moves an account one place earlier or later among the accounts of its kind: the order routing tries them in under the priority strategy and the order the accounts panel lists them in. Reverse with the other direction. Runs only when the user asked.',
  input: Schema.Struct({ account: AccountId, direction: Schema.Literals(['earlier', 'later']) }),
  output: Schema.Array(Account),
  error: AccountsError,
})

/** A context window choice in tokens. */
const Tokens = Schema.Int.check(Schema.isGreaterThan(0))

/** One model of an account as the AI accounts panel and a model picker draw it: the account's own settings over the catalog's. */
export const AccountModelRow = Schema.Struct({
  /** As the account's CLI or provider names it (`gpt-6-luna`, `deepseek/deepseek-chat`). */
  id: Schema.String,
  /** The reasoning efforts this account's runtime takes for the model; empty: the model takes none. */
  efforts: Schema.Array(Schema.String),
  /** This account's own effort for the model; null: Auto (the account default, else the provider's). */
  effort: Schema.NullOr(Schema.String),
  /** What Auto means here: the account's default effort when the model takes it, else null (the provider decides). */
  autoEffort: Schema.NullOr(Schema.String),
  /** The catalog's context window, when the model catalog knows it. */
  contextWindow: Schema.NullOr(Tokens),
  /** Smaller windows this account may cap the model to. */
  contextWindowChoices: Schema.Array(Tokens),
  /** This account's own cap; null: the catalog's window. */
  contextWindowOverride: Schema.NullOr(Tokens),
  /** Offered in the model picker for this account. */
  shown: Schema.Boolean,
  favorite: Schema.Boolean,
  /** Added by hand (`addModel`), not returned by the catalog. */
  custom: Schema.Boolean,
  /** Something about the row is this account's own choice rather than the provider default. */
  overridden: Schema.Boolean,
})
export type AccountModelRow = typeof AccountModelRow.Type

export const AccountModelSettings = Schema.Struct({
  account: AccountId,
  kind: AccountKind,
  /** True: the provider defaults apply and this account's customizations are kept but paused. */
  inherit: Schema.Boolean,
  /** The effort every model that takes one uses when it has none of its own; null: Auto. */
  defaultEffort: Schema.NullOr(Schema.String),
  /** The efforts `defaultEffort` may take. */
  effortChoices: Schema.Array(Schema.String),
  /** Every model in this account's order: favourites first, then the order the account chose, then the catalog's. */
  models: Schema.Array(AccountModelRow),
  shown: Count,
  available: Count,
  /** How the model list was learned, in one line a panel can show. */
  catalog: Schema.Struct({ state: Schema.Literals(['discovered', 'configured', 'unavailable']), detail: Schema.String }),
})
export type AccountModelSettings = typeof AccountModelSettings.Type

export const accountsModelSettings = defineOperation({
  id: 'accounts.modelSettings',
  kind: 'query',
  description:
    "One account's models with its own settings over the catalog's: which are shown in the model picker, favourites, order, reasoning effort, context window cap, models added by hand, and whether the account inherits the provider defaults. A subscription account's list is its CLI's own catalog (read in its profile at most once per catalog TTL, spending no tokens); an API key's is models.list for its provider. Read-only.",
  input: AccountRef,
  output: AccountModelSettings,
  error: AccountsError,
})

const ModelName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/))

export const AccountModelSettingsChange = Schema.Struct({
  account: AccountId,
  /** true: use the provider defaults (customizations are kept, paused); false: this account's own settings apply. */
  inherit: Schema.optionalKey(Schema.Boolean),
  /** The account-wide effort; null: Auto. */
  defaultEffort: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The model the per-model fields below change, as accounts.modelSettings lists it. */
  model: Schema.optionalKey(ModelName),
  shown: Schema.optionalKey(Schema.Boolean),
  favorite: Schema.optionalKey(Schema.Boolean),
  /** One of the model's efforts; null: Auto. */
  effort: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** A cap in tokens below the catalog's window; null: the catalog's window. */
  contextWindow: Schema.optionalKey(Schema.NullOr(Tokens)),
  /** Moves `model` one place in this account's order. */
  move: Schema.optionalKey(Schema.Literals(['up', 'down'])),
  /** A model id the catalog does not return, offered for this account from now on. */
  addModel: Schema.optionalKey(ModelName),
  /** A model added by hand, removed again. */
  removeModel: Schema.optionalKey(ModelName),
  /** true: show every model in the picker; false: hide them all. */
  showAll: Schema.optionalKey(Schema.Boolean),
})
export type AccountModelSettingsChange = typeof AccountModelSettingsChange.Type

export const accountsModelSettingsUpdate = defineOperation({
  id: 'accounts.modelSettings.update',
  kind: 'mutation',
  description:
    "Changes one account's model settings and answers them as accounts.modelSettings does: show or hide a model in the picker, star it, move it, set its reasoning effort or context window cap, add or remove a model by id, show or hide all, set the account's default effort, or switch between the provider defaults and this account's own settings. A per-model change names `model`. Changing anything but a context window switches the account to its own settings. Every change is reversible by the opposite value. Runs only when the user asked.",
  input: AccountModelSettingsChange,
  output: AccountModelSettings,
  error: AccountsError,
})

export const RecoveryEntry = Schema.Struct({
  account: AccountId,
  displayName: Schema.String,
  kind: AccountKind,
  /** `exhausted`: routing skips it until `until`; `signed-out`: until a status check sees it signed in. */
  state: Schema.Literals(['exhausted', 'signed-out']),
  until: Schema.NullOr(Millis),
  reason: Schema.String,
  /** The next step, in words, with the command. */
  hint: Schema.String,
})
export type RecoveryEntry = typeof RecoveryEntry.Type

export const accountsRecovery = defineOperation({
  id: 'accounts.recovery',
  kind: 'query',
  description:
    'The enabled accounts routing skips right now and how each recovers: spent ones with the reset that frees them, signed-out ones with the sign-in to run. `account` narrows to one. Reads stored state only; no CLI runs.',
  input: Schema.Struct({ account: Schema.optionalKey(AccountId) }),
  output: Schema.Array(RecoveryEntry),
  error: AccountsError,
})

export const accountsClearRefusal = defineOperation({
  id: 'accounts.clearRefusal',
  kind: 'mutation',
  description:
    "Lifts the hold a provider's quota refusal put on an account (accounts.markRefused), for a plan topped up or reset early: routing may try it again now. A plan window the last quota read saw spent still holds until its reset. Reverse with accounts.markRefused. Runs only when the user asked.",
  input: AccountRef,
  output: AccountView,
  error: AccountsError,
})

export const accountsOperations = [
  accountsList,
  accountsUpdate,
  accountsMove,
  accountsModelSettings,
  accountsModelSettingsUpdate,
  accountsRecovery,
  accountsClearRefusal,
  accountsWorking,
  accountsThread,
  accountsUseForThread,
  accountsDeclare,
  accountsDetect,
  accountsAdopt,
  accountsAdd,
  accountsLogin,
  accountsStatus,
  accountsModels,
  accountsQuota,
  accountsEnable,
  accountsDisable,
  accountsRemove,
  accountsMarkRefused,
  accountsObserveRateLimits,
  accountsRefresh,
  accountsRank,
  accountsSelect,
] as const
