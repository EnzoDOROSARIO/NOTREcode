import { DropCryptoLayer } from '@maocode/drop/seal'
import { contribute, contributeEach, definePlugin } from '@maocode/kernel'
import { Secrets } from '@maocode/runtime-contracts/secrets'
import { Clock, Context, Effect, Layer } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import {
  secretsAudit,
  secretsGrantsApprove,
  secretsGrantsList,
  secretsGrantsPropose,
  secretsGrantsRevoke,
  secretsRun,
  secretsShareLease,
  secretsShareResolve,
  sharingOperations,
} from './contracts.ts'
import { makeRun } from './run.ts'
import type { SecretSharingOptions } from './settings.ts'
import { makeSharing } from './sharing.ts'
import { makeSharingStore } from './store.ts'
import { secretsPanel } from './ui-metadata.ts'

export interface SecretSharingPluginOptions extends SecretSharingOptions {
  /** The clock grants and leases are stamped with; tests pass their own. */
  readonly now?: Effect.Effect<number>
}

/**
 * Secret sharing across the owner's machines: grants approved by a person, per-run resolution over the signed peer
 * channel, sealed to the run's own key, masked output and an audit row per resolution. The two peer-facing operations
 * join federation's allowlist by id, so the plugin loads (and the owner side works locally) without federation.
 */
export const makeSecretSharingPlugin = (options: SecretSharingPluginOptions = {}) =>
  definePlugin({
    id: 'secret-sharing',
    version: '0.1.0',
    operations: [...sharingOperations],
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const secrets = yield* Secrets
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const store = yield* makeSharingStore(sql)
      const crypto = yield* Layer.build(DropCryptoLayer)
      const sharing = makeSharing({
        store,
        secrets,
        crypto,
        random: Context.get(crypto, SecureRandom.SecureRandom),
        now: options.now ?? Clock.currentTimeMillis,
        owners: options.owners ?? ['local'],
        leaseTtlMs: options.leaseTtlMs ?? 86_400_000,
      })
      const run = makeRun({
        crypto,
        retryMs: options.retryMs ?? 5_000,
        defaultWaitMs: options.waitMs ?? 600_000,
        leaseCheckMs: options.leaseCheckMs ?? 30_000,
      })
      return [
        contribute(secretsGrantsList).impl({ name: 'sqlite', strength: 'default', run: sharing.list }),
        contribute(secretsGrantsPropose).impl({ name: 'sqlite', strength: 'default', run: sharing.propose }),
        contribute(secretsGrantsApprove).impl({ name: 'sqlite', strength: 'default', run: sharing.approve }),
        contribute(secretsGrantsRevoke).impl({ name: 'sqlite', strength: 'default', run: sharing.revoke }),
        contribute(secretsAudit).impl({ name: 'sqlite', strength: 'default', run: sharing.audit }),
        contribute(secretsShareResolve).impl({ name: 'sqlite', strength: 'default', run: sharing.resolve }),
        contribute(secretsShareLease).impl({ name: 'sqlite', strength: 'default', run: sharing.lease }),
        contribute(secretsRun).impl({
          name: 'peer',
          strength: 'default',
          run: input => run(input).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
        }),
        // Reachable from another installation only through these two resource-free allowlist entries.
        contributeEach({
          select: operation => operation.id === 'peers.operations',
          build: () => ({
            phase: 'finalize',
            name: 'secret-sharing-peer',
            map: (entries: ReadonlyArray<unknown>) => Effect.succeed([...entries, { operation: secretsShareResolve.id }, { operation: secretsShareLease.id }]),
          }),
        }),
        // The Secrets page, selected by id so the plugin never depends on the layout package.
        contributeEach({
          select: operation => operation.id === 'ui.contributions',
          build: () => ({
            phase: 'finalize',
            name: 'ui-secret-sharing',
            map: (entries: ReadonlyArray<unknown>, input: { readonly slot?: string | undefined }) =>
              Effect.succeed(input.slot === undefined ? [...entries, secretsPanel] : entries),
          }),
        }),
      ]
    }),
  })
