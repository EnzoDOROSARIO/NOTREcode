import { Host } from '@notrecode/host'
import { definePlugin } from '@notrecode/kernel/plugin'
import { registerSecretBackend } from '@notrecode/runtime-contracts/secret-backends'
import { type Duration, Effect } from 'effect'
import type { SecretVaultsOptions } from './settings.ts'
import { vaultBackend } from './vault-backend.ts'
import { vaults } from './vaults.ts'

/** What the plugin factory takes. Tests pass a fake `PATH` and platform; the builtin passes the decoded config only. */
export interface SecretVaultsPluginOptions {
  /** `darwin`, `linux` or `win32`. Default: the running host's platform. */
  readonly platform?: string | undefined
  /** The environment PATH detection reads and children inherit. Default: the host's whole environment. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** `plugins.builtin.secret-vaults.config`: one optional block per vault, each with its per-alias map and order. */
  readonly vaults?: SecretVaultsOptions | undefined
  /** How long a vault's readiness answer is reused (default thirty seconds); tests pass zero to see every change. */
  readonly probeTtl?: Duration.Input | undefined
  /** How long one vault command may run (default ten seconds); tests shorten it to prove a hung vault is bounded. */
  readonly timeout?: Duration.Input | undefined
}

/**
 * The vault integrations, read-only and off by default: each CLI registers a backend that detects itself, reports
 * `ready`, `locked`, `missing` or `unsupported` with the one command that fixes it, and reads an alias only through the
 * plugin's per-alias map. No operation is exposed here: the rows and reads land in the `secrets.backends` /
 * `secrets.backend.*` seams the secret-stores plugin defines, so enabling this plugin alone leaves the seams absent
 * (`whenLoaded` skips them) instead of failing.
 */
export const secretVaultsPlugin = (options: SecretVaultsPluginOptions = {}) =>
  definePlugin({
    id: 'secret-vaults',
    version: '0.1.0',
    setup: Effect.gen(function* () {
      const host = yield* Host
      const platform = options.platform ?? host.platform
      const env = options.env ?? (yield* host.env)
      const backends = yield* Effect.forEach(vaults, definition => {
        const settings = options.vaults?.[definition.id]
        return Effect.map(vaultBackend({ definition, platform, env, settings, probeTtl: options.probeTtl, timeout: options.timeout }), backend => ({
          backend,
          order: settings?.order,
        }))
      })

      return backends.flatMap(({ backend, order }) => registerSecretBackend(order === undefined ? backend : { ...backend, order }))
    }),
  })
