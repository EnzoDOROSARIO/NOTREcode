import { definePlugin } from '@notrecode/kernel/plugin'
import { operationsContracts, operationsExplain, runtimeInfo, trustGrant, trustRevoke, trustStatus } from '@notrecode/runtime'
import {
  secretBackends,
  secretsBackendGet,
  secretsBackendNames,
  secretsBackendRemove,
  secretsBackendSet,
  secretsRemove,
  secretsSet,
} from '@notrecode/runtime-contracts/secret-backends'
import { secretsList } from '@notrecode/runtime-contracts/secrets'
import { Effect } from 'effect'
import { contractRows } from './contract-loaders.gen.ts'

/**
 * The operations the CLI serves itself: the runtime's own registry and trust surface, plus the secrets surface a release
 * ships. No generated row names them, because they are not a plugin's contracts.
 */
export const runtimeContracts = [
  runtimeInfo,
  operationsExplain,
  operationsContracts,
  trustStatus,
  trustGrant,
  trustRevoke,
  secretsList,
  secretBackends,
  secretsSet,
  secretsRemove,
  secretsBackendGet,
  secretsBackendNames,
  secretsBackendSet,
  secretsBackendRemove,
] as const

/**
 * Every operation contract the CLI can reach, without a single implementation or plugin module: `notre ops` boots this and
 * lists it, so listing costs no storage, no model provider, no tools and no agent loop. The rows are
 * `contract-loaders.gen.ts`, one lazy import per plugin contract module (`tooling/plugin-contracts`), so a `notre` command
 * that never lists an operation never reads one of those modules. Implementations come from the real plugins in the
 * profile a command boots (see `profile.ts`).
 */
export const contractsPlugin = Effect.map(
  Effect.forEach(contractRows, row => Effect.promise(row.operations), { concurrency: 'unbounded' }),
  lists =>
    definePlugin({
      id: 'cli-contracts',
      version: '0.1.0',
      operations: [...lists.flat(), ...runtimeContracts],
      setup: Effect.succeed([]),
    }),
)
