import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'

/** `secret:ALIAS` → the item name this vault's CLI reads. A value is never written back: v1 only reads. */
const VaultItems = Schema.Record(Schema.String, Schema.String.annotate({ [settingKindKey]: 'secret' }))

/** What one vault integration reads: the per-alias map, and where it sits in the resolution order. */
export const VaultSettings = Schema.Struct({
  names: Schema.optionalKey(VaultItems).annotate({
    description: '`secret:ALIAS` → the item name in this vault; an alias it does not list is never read from this vault.',
  }),
  items: Schema.optionalKey(VaultItems).annotate({
    description: '1Password only: `secret:ALIAS` → an `op://vault/item/field` reference; every other vault reads `names` instead.',
  }),
  order: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))).annotate({
    description: 'Lookup order for this vault (default 20): lower is tried first, after the OS keyring and before the plain file.',
  }),
})
export type VaultSettings = typeof VaultSettings.Type

/**
 * `plugins.builtin.secret-vaults.config`: one optional block per vault CLI, so enabling the built-in never reads a value
 * anywhere the user did not map an alias to. Read-only in v1: a vault that holds a key is never written or deleted
 * through notrecode, it stays the only writer.
 */
export const SecretVaultsOptions = Schema.Struct({
  'secret-cli': Schema.optionalKey(VaultSettings).annotate({
    description: 'The user-owned `secret` CLI: alias → item name, read with `secret get`; the vault stays the only writer.',
  }),
  op: Schema.optionalKey(VaultSettings).annotate({
    description: '1Password CLI: each alias → an `op://vault/item/field` reference read with `op read`; read-only here.',
  }),
  bw: Schema.optionalKey(VaultSettings).annotate({
    description: 'Bitwarden CLI: alias → the item name `bw get password` reads; needs an unlocked `BW_SESSION` where the server starts.',
  }),
  pass: Schema.optionalKey(VaultSettings).annotate({
    description: 'pass: alias → the entry under `notrecode/` that `pass show` reads (its first line); read-only here.',
  }),
  doppler: Schema.optionalKey(VaultSettings).annotate({
    description: 'Doppler CLI: alias → the secret name `doppler secrets get --plain` reads; needs `doppler login` before the server starts.',
  }),
})
export type SecretVaultsOptions = typeof SecretVaultsOptions.Type
