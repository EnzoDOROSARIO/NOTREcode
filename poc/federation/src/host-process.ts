import { Effect, Fiber, Schema } from 'effect'
import { capabilitiesGrant, federatedOperations, Invitation, threadsCreate } from './contracts.ts'
import { startInstallation } from './installation.ts'

/**
 * Runs one installation in its own OS process: `node host-process.ts <db path> <grantee did>`.
 * Prints one JSON invitation line on stdout, then serves until SIGTERM.
 */
const [databasePath, grantee] = process.argv.slice(2)

const main = Effect.gen(function* () {
  if (databasePath === undefined || grantee === undefined) return yield* Effect.die('usage: host-process.ts <db path> <grantee did>')
  const installation = yield* startInstallation({ databasePath })
  const { resource } = yield* installation.kernel.invoke(threadsCreate, { title: 'cross-process' })
  const invitation = yield* installation.kernel.invoke(capabilitiesGrant, { resource, grantee, operations: federatedOperations, ttlMs: 600_000 })
  process.stdout.write(`${Schema.encodeSync(Schema.fromJsonString(Invitation))(invitation)}\n`)
  return yield* Effect.never
}).pipe(Effect.scoped)

const fiber = Effect.runFork(main)
process.on('SIGTERM', () => Effect.runFork(Fiber.interrupt(fiber)))
