import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { layerFederatedInstallation } from '@notrecode/federation/node'
import { type Exposure, toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { teamPlugin } from '@notrecode/team'
import { Effect, FileSystem, Layer, type Scope } from 'effect'
import { expand } from './distributed-operations.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie))

/** The finalize phase of an exposure contribution: the entries it appends to what the generation already exposes. */
type Appended = {
  readonly phase: 'finalize'
  readonly name: string
  readonly map: (output: ReadonlyArray<Exposure>, input: typeof toolsExposed.input.Type) => Effect.Effect<ReadonlyArray<Exposure>>
}

/**
 * The entries of the team plugin's `exposeTools` contribution, read from the plugin's own declaration rather than from
 * the contracts: that finalize map is the one place `_tag: 'Tool'` is decided, so an operation it marks as a tool
 * without a group is what this file catches. The setup runs for real (sqlite, the installation key federation stores).
 */
const teamIngredients = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-team-admin-' })
  const contributions = yield* Effect.gen(function* () {
    const services = yield* Layer.build(layerFederatedInstallation({ url: 'http://127.0.0.1:1' }))
    return yield* Effect.provideContext(teamPlugin.setup, services)
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: `${directory}/team.sqlite` })))
  // `whenLoaded` expands one contribution into an each-contribution for the operation it names; both shapes carry a spec.
  const specs = contributions.flatMap(entry => {
    const spec =
      'spec' in entry ? (entry.operationId === toolsExposed.id ? entry.spec : undefined) : entry.select(toolsExposed) ? entry.build(toolsExposed) : undefined
    return spec === undefined ? [] : [spec]
  })
  const declared = specs.find((spec): spec is Appended => spec.phase === 'finalize' && spec.name === 'expose-team')
  assert.isDefined(declared, 'the team plugin declares its exposures with exposeTools({ name: "team" })')
  return yield* declared.map([], {})
})

/**
 * Rule 11 collection, own commit: a roster names every teammate's installation key and url and the threads they see,
 * and `team.policy` decides whether whoever asks may join. So they are owner decisions like `team.remove`.
 * `grantOf` (packages/runtime/src/server.ts) hands every exposed tool outside the admin audience to a `@tools`
 * client, which is what a paired phone and a relay device carry.
 *
 * Reading the ids from the plugin's `Tool` entries means the next `team.*` tool fails here instead of landing ungrouped.
 */
describe('team tools are owner operations', () => {
  live('keeps every team tool, but the peer ones, on @admin', () =>
    Effect.gen(function* () {
      const entries = yield* teamIngredients
      const tools = entries.filter(entry => entry._tag === 'Tool').map(entry => entry.operation)
      assert.isAbove(tools.length, 0, 'the team plugin exposes tools, so this guard is not vacuous')
      for (const operation of ['team.repos', 'team.policy'])
        assert.include(tools, operation, `${operation} is a team tool, so it is part of what this test reads`)
      for (const operation of tools) {
        if (operation.startsWith('team.peer.')) continue
        assert.include(
          expand(['@admin']),
          operation,
          `${operation} changes or reveals a team, so a paired device must not reach it: add it to the admin audience (exposure on its contract)`,
        )
      }
    }),
  )
})
