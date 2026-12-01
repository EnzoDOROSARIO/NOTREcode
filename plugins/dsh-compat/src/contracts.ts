import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

const JsonObject = Schema.Record(Schema.String, Schema.Json)

/** A DSH/dshx contribution that became a maocode one: what it was, and what it is now. */
export const MappedRow = Schema.Struct({
  kind: Schema.Literals(['tool', 'setting', 'guard', 'event', 'typert', 'profile', 'patch']),
  from: Schema.String,
  to: Schema.String,
  note: Schema.optionalKey(Schema.String),
})
export type MappedRow = typeof MappedRow.Type

/** A DSH/dshx contribution maocode does not carry, with the reason and what to do instead. */
export const SkippedRow = Schema.Struct({
  kind: Schema.Literals(['tool', 'service', 'command', 'prompt', 'client', 'event', 'setting', 'patch', 'api', 'package']),
  name: Schema.String,
  reason: Schema.String,
})
export type SkippedRow = typeof SkippedRow.Type

export const DshState = Schema.Literals(['active', 'waiting', 'failed', 'unsupported'])
export type DshState = typeof DshState.Type

/**
 * What loading a DSH plugin unmodified gives: every registration mapped or skipped with its reason. Settings appear as
 * a JSON Schema (from its Schemastery `Config`) and the names of its keys; values never appear, since DSH profiles may
 * hold plaintext credentials.
 */
export const DshReport = Schema.Struct({
  package: Schema.Struct({ name: Schema.String, version: Schema.String, root: Schema.String }),
  /** The maocode plugin id an import installs (`dsh-<package>`). */
  pluginId: Schema.String,
  state: DshState,
  /** True when an import would serve at least one operation or guard. */
  importable: Schema.Boolean,
  mapped: Schema.Array(MappedRow),
  skipped: Schema.Array(SkippedRow),
  settings: Schema.NullOr(
    Schema.Struct({
      /** The Loader row id, which dshx requires to equal the settings namespace. */
      namespace: Schema.String,
      /** JSON Schema 2020-12 of the plugin's settings, converted from its Schemastery `Config`. */
      schema: JsonObject,
      /** The keys the import passes to the plugin (from `--profile`); values are never shown. */
      keys: Schema.Array(Schema.String),
    }),
  ),
  /** What to do next. */
  hint: Schema.String,
})
export type DshReport = typeof DshReport.Type

export class DshCompatError extends Schema.TaggedError<DshCompatError>()('DshCompatError', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const Grant = Schema.Array(Schema.NonEmptyString)

export const dshInspect = defineOperation({
  id: 'dsh.inspect',
  kind: 'query',
  description:
    'Load one DSH/Cordis plugin package (a directory with package.json and dist/, e.g. ~/dev/dshfiles/plugins/@dshfiles/policies) unmodified in a confined process and report what maps onto maocode (tools → operations, settings → config Schema, tool guards → admit, events → events.publish) and what is skipped and why. Changes nothing. `profile` names a DSH profile directory whose row for this package supplies the settings.',
  input: Schema.Struct({
    path: Schema.NonEmptyString,
    profile: Schema.optionalKey(Schema.NonEmptyString),
  }),
  output: DshReport,
  error: DshCompatError,
})

/** One `@dshfiles/policies` rule as a native `policies` rule. */
export const ConvertedPolicy = Schema.Struct({
  name: Schema.String,
  /** The DSH tool name it covered. */
  from: Schema.String,
  tool: Schema.String,
  match: Schema.String,
  reason: Schema.String,
  enabled: Schema.Boolean,
  note: Schema.NullOr(Schema.String),
})
export type ConvertedPolicy = typeof ConvertedPolicy.Type

export const UnconvertedPolicy = Schema.Struct({ name: Schema.String, tool: Schema.String, reason: Schema.String })
export type UnconvertedPolicy = typeof UnconvertedPolicy.Type

export const PolicyConversion = Schema.Struct({
  profile: Schema.String,
  rules: Schema.Array(ConvertedPolicy),
  unconverted: Schema.Array(UnconvertedPolicy),
  /** Rules saved with policies.save (apply), by name. */
  saved: Schema.Array(Schema.String),
  applied: Schema.Boolean,
  hint: Schema.String,
})
export type PolicyConversion = typeof PolicyConversion.Type

const ImportResult = Schema.Struct({
  report: DshReport,
  /** The installed plugin, or null when nothing was installed (dry run, or nothing importable). */
  installed: Schema.NullOr(Schema.Struct({ id: Schema.String, version: Schema.String, directory: Schema.String })),
  /** A native maocode plugin replaces this package; for policies with a profile, the rules it would convert (preview). */
  nativePort: Schema.optionalKey(Schema.Struct({ plugin: Schema.String, hint: Schema.String, policies: Schema.NullOr(PolicyConversion) })),
})
type ImportResult = typeof ImportResult.Type

export const dshImport = defineOperation({
  id: 'dsh.import',
  kind: 'mutation',
  description:
    'Import one DSH/Cordis plugin package as a maocode plugin: inspect it (dsh.inspect), write a generated plugin directory and install it with plugins.install, so it runs isolated with exactly `grant` (none by default) and its tools become operations on every channel. `profile` takes the settings from that DSH profile; `guard` lists other operations its tool guards also admit. Runs only when the user asked.',
  input: Schema.Struct({
    path: Schema.NonEmptyString,
    profile: Schema.optionalKey(Schema.NonEmptyString),
    /** Grant tokens passed to plugins.install (`net`, `fs.write:<path>`, `operation:events.publish`, `trusted`…). */
    grant: Schema.optionalKey(Grant),
    /** Operation ids its tool guards also admit (`shell.run`); its own operations are always guarded. */
    guard: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    /** Report and write the generated directory, but do not install. */
    dryRun: Schema.optionalKey(Schema.Boolean),
  }),
  output: ImportResult,
  error: DshCompatError,
})

export const SyncRow = Schema.Struct({
  id: Schema.String,
  package: Schema.String,
  from: Schema.String,
  to: Schema.String,
  changed: Schema.Boolean,
  state: DshState,
  /** Operations added or removed since the last import. */
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
})
export type SyncRow = typeof SyncRow.Type

export const dshSync = defineOperation({
  id: 'dsh.sync',
  kind: 'mutation',
  description:
    'Re-import every imported DSH plugin from its upstream package (after a dshfiles rebuild or a DSH upgrade): reload each one whose build changed and report its version change and the operations it added or removed. `dryRun` only reports. Runs only when the user asked.',
  input: Schema.Struct({ dryRun: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Array(SyncRow),
  error: DshCompatError,
})

export const ProfileRow = Schema.Struct({
  /** The Loader row id. */
  id: Schema.String,
  /** The package the row loads (`@dshfiles/policies`, `@deepseek-ai/dsh-tool-bash`). */
  package: Schema.String,
  enabled: Schema.Boolean,
  /** `import`: a DSH plugin package found under `pluginsRoot`; `native`: a DSH built-in with a maocode equivalent; `skip`: neither. */
  action: Schema.Literals(['import', 'native', 'skip']),
  /** The package directory to import, or the maocode equivalent of a native row. */
  target: Schema.String,
  /** Setting keys of the row (values are never shown); secret-looking keys are listed and never imported. */
  configKeys: Schema.Array(Schema.String),
  secretKeys: Schema.Array(Schema.String),
})
export type ProfileRow = typeof ProfileRow.Type

export const dshProfile = defineOperation({
  id: 'dsh.profile',
  kind: 'query',
  description:
    'Read a DSH profile directory (cordis.yml plus its cordis.patch.yml rows), compose it the way DSH does, and map each Loader row onto maocode: a DSH plugin package to import (with the dsh.import command), a native DSH plugin with its maocode built-in equivalent, or skipped. Shows setting keys, never values. Changes nothing.',
  input: Schema.Struct({
    profile: Schema.NonEmptyString,
    /** Where `@dshfiles/<name>` packages live (default: the dshfiles checkout, ~/dev/dshfiles/plugins/@dshfiles). */
    pluginsRoot: Schema.optionalKey(Schema.NonEmptyString),
  }),
  output: Schema.Struct({ profile: Schema.String, rows: Schema.Array(ProfileRow), patches: Schema.Array(SkippedRow) }),
  error: DshCompatError,
})

export const dshPolicies = defineOperation({
  id: 'dsh.policies',
  kind: 'mutation',
  description:
    'Convert the deny rules a DSH profile configures for @dshfiles/policies into native maocode policies: renames DSH tools to operation ids (bash → shell.run, apply_patch → fs.applyPatch, mcp__x → mcp.x) and lists rules it cannot convert. Without apply it only previews. `apply: true` needs `confirm: true`, saves each rule with policies.save (a person only) and runs only when the user asked.',
  input: Schema.Struct({
    profile: Schema.NonEmptyString,
    apply: Schema.optionalKey(Schema.Boolean),
    confirm: Schema.optionalKey(Schema.Boolean),
  }),
  output: PolicyConversion,
  error: DshCompatError,
})

/**
 * One DSH account row, projected: identity and layout only. Never a key, a token or a file's content; a keyed row keeps
 * the *name* of the environment variable DSH reads, which is what a person needs to bind a maocode secret instead.
 */
export const DshAccountRow = Schema.Struct({
  /** The DSH route slug (`codex_work_<32 hex>`), the same row DSH's accounts page shows. */
  instanceId: Schema.String,
  /** The DSH kind (`codex`, `claude`, `opencode-go`, `github-copilot`, `mistral`, `vibe`, `commandcode`, …). */
  kind: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  /** `codex`: the shared Codex home. `claude`: its `CLAUDE_CONFIG_DIR`. `vibe`: its `VIBE_HOME`. Empty in DSH means the CLI's own default home. */
  home: Schema.NullOr(Schema.String),
  /** `codex`: the per-account home holding a private `auth.json`, when the row splits it from the shared one. */
  shadowHome: Schema.NullOr(Schema.String),
  /** A keyed row's environment variable *name*; the value stays DSH's and is never read. */
  keyVariable: Schema.NullOr(Schema.String),
  /** DSH's pay-as-you-go toggle, which becomes maocode's `allowExtraUsage`. */
  extraUsage: Schema.Boolean,
})
export type DshAccountRow = typeof DshAccountRow.Type

/** And where that row went: a home attached, a secret bound, or the reason it stayed behind with the next step. */
export const AccountsImportRow = Schema.Struct({
  instanceId: Schema.String,
  /** The DSH kind the row was written with. */
  dshKind: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  home: Schema.NullOr(Schema.String),
  shadowHome: Schema.NullOr(Schema.String),
  keyVariable: Schema.NullOr(Schema.String),
  extraUsage: Schema.Boolean,
  /** `home`: attach an official CLI home; `secret`: bind a maocode secret alias; `skipped`: not importable as it stands; `conflict`: an id or home another account holds. */
  action: Schema.Literals(['home', 'secret', 'skipped', 'conflict']),
  /** The maocode account kind it becomes, or null when it stays behind. */
  kind: Schema.NullOr(Schema.Literals(['claude', 'codex', 'opencode', 'copilot', 'vibe', 'api'])),
  /** The maocode account id (`mao accounts list` shows it). Stable across runs, because it comes from the DSH slug. */
  account: Schema.NullOr(Schema.String),
  /** The absolute official CLI home it attaches, or the `secret:ALIAS` it binds. */
  target: Schema.NullOr(Schema.String),
  /** Whether this run created the account (a preview never does). */
  imported: Schema.Boolean,
  /** Why the row stayed behind, and what holds it. */
  reason: Schema.NullOr(Schema.String),
  /** What to do about it, in the user's words: no dead end, and copyable commands for a row with no reusable home. */
  hint: Schema.NullOr(Schema.String),
})
export type AccountsImportRow = typeof AccountsImportRow.Type

const ImportCounts = Schema.Struct({
  /** Store rows read. */
  rows: Schema.Int,
  /** Rows whose home can be attached. */
  home: Schema.Int,
  /** Rows whose key binds an existing `secret:` alias. */
  secret: Schema.Int,
  /** Rows that stay behind, with their reason. */
  skipped: Schema.Int,
  /** Rows whose id or home another account already holds. */
  conflict: Schema.Int,
  /** Accounts created by this run. */
  imported: Schema.Int,
})

export const AccountsImportResult = Schema.Struct({
  /** The one file read: `<DSH_HOME>/plugins/ai-accounts/accounts.json`. */
  source: Schema.String,
  /** True when the accounts were created; false for a preview, which writes nothing. */
  applied: Schema.Boolean,
  rows: Schema.Array(AccountsImportRow),
  counts: ImportCounts,
  hint: Schema.String,
})
export type AccountsImportResult = typeof AccountsImportResult.Type

const SecretRef = Schema.String.check(Schema.isPattern(/^secret:[A-Za-z_][A-Za-z0-9_]*$/))

export const dshAccountsImport = defineOperation({
  id: 'dsh.accountsImport',
  kind: 'mutation',
  description:
    "Imports DSH account metadata and attaches the official CLI homes DSH already has: reads <DSH_HOME>/plugins/ai-accounts/accounts.json (bounded; keys, tokens and file contents are never read or shown) and previews, or with `apply` creates, one maocode account per row through accounts.add with the row's absolute profileDir — adopted, never owned, so the CLI home stays DSH's. Codex maps to its effective home (the shared one, a materialized private one, or a DSH-managed direct one), Claude to its CLAUDE_CONFIG_DIR, Vibe to its VIBE_HOME; an OpenCode or Copilot home only when `homes` names an existing official CLI home for that row, and a keyed Mistral or Command Code row only when `secrets` binds an existing `secret:` alias (a Go subscription is never turned into an API key). A person at this installation runs it: agents and remote callers are refused. Runs only when the user asked.",
  input: Schema.Struct({
    dshHome: Schema.optionalKey(Schema.NonEmptyString).annotate({
      description: 'The DSH home to read (`$DSH_HOME`, else `~/.dsh`); only its plugins/ai-accounts/accounts.json is read.',
    }),
    apply: Schema.optionalKey(Schema.Boolean).annotate({
      description: 'Create the accounts through accounts.add; without it this is a preview that writes nothing.',
    }),
    homes: Schema.optionalKey(Schema.Record(Schema.String, Schema.NonEmptyString)).annotate({
      description:
        'A JSON object mapping a DSH instanceId to an existing official CLI home, as an absolute path: what an OpenCode or Copilot row needs, and what overrides the home a row names.',
    }),
    secrets: Schema.optionalKey(Schema.Record(Schema.String, SecretRef)).annotate({
      description:
        "A JSON object mapping a DSH instanceId to an existing `secret:ALIAS` in maocode's own store: what a keyed Mistral or Command Code row needs. The key DSH holds is never read.",
    }),
  }),
  output: AccountsImportResult,
  error: DshCompatError,
})

export const operations = [dshInspect, dshImport, dshSync, dshProfile, dshPolicies, dshAccountsImport]
