import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Effect, Schema, Stdio, Stream } from 'effect'
import { capabilitiesGrant, federatedOperations, Invitation, threadsCreate } from './contracts.ts'
import { startInstallation } from './installation.ts'
import { NodeFederationLayer } from './platform.ts'

/**
 * Runs one installation in its own OS process: `node host-process.ts <db path> <grantee did>`.
 * Prints one JSON invitation line on stdout, then serves until SIGTERM.
 */
const main = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const [databasePath, grantee] = yield* stdio.args
  if (databasePath === undefined || grantee === undefined) return yield* Effect.die('usage: host-process.ts <db path> <grantee did>')
  const installation = yield* startInstallation({ databasePath })
  const { resource } = yield* installation.kernel.invoke(threadsCreate, { title: 'cross-process' })
  const invitation = yield* installation.kernel.invoke(capabilitiesGrant, { resource, grantee, operations: federatedOperations, ttlMs: 600_000 })
  yield* Stream.make(`${Schema.encodeSync(Schema.fromJsonString(Invitation))(invitation)}\n`).pipe(Stream.run(stdio.stdout({ endOnDone: false })))
  return yield* Effect.never
}).pipe(Effect.scoped, Effect.provide(NodeFederationLayer))

NodeRuntime.runMain(main)
