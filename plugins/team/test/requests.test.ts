import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { peersAsk, peersOperations } from '@notrecode/federation/contracts'
import { startInstallation } from '@notrecode/federation/node'
import { teamPlugin } from '../src/plugin.ts'
import { TeamRequests, teamRequestsPlugin } from '../src/requests.ts'
import { Effect, Exit, FileSystem, Path } from 'effect'

/**
 * The team surface of a join request is the generic members one: a teammate installation asks the owner's organization,
 * an admin answers, and the team plugin only names those calls. That means `members.request` must be on the peer
 * allowlist of the installation the team's admins answer on, which is what the seam registers.
 */
describe('asking to join a team', () => {
  it.live(
    'the team seam allowlists the membership requests, and an installation without it refuses the call at the allowlist',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-team-requests-' })
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [teamRequestsPlugin] })
        const plain = yield* startInstallation({ databasePath: path.join(directory, 'plain.sqlite'), plugins: [teamPlugin] })
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })

        const listed = (yield* a.kernel.invoke(peersOperations, {})).map(entry => entry.operation)
        for (const operation of ['members.request', 'members.decide']) assert.include(listed, operation, `the seam allowlists ${operation}`)

        const admitted = yield* Effect.exit(b.kernel.invoke(peersAsk, { url: a.url, operation: 'members.request', input: { org: 'acme' } }))
        assert.isTrue(Exit.isFailure(admitted), 'membership is not installed there, so the call itself fails')
        assert.notInclude(
          JSON.stringify(admitted),
          'is not federated',
          'the seam allowlisted it: the refusal is about the operation nobody serves, never about the allowlist',
        )

        const refused = yield* Effect.exit(b.kernel.invoke(peersAsk, { url: plain.url, operation: 'members.request', input: { org: 'acme' } }))
        assert.isTrue(Exit.isFailure(refused))
        assert.include(JSON.stringify(refused), 'is not federated', 'without the seam the allowlist refuses it before the kernel sees it')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a join the owner’s installation refuses comes back as one typed team failure that names the next step',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-team-requests-refused-' })
        const owner = yield* startInstallation({ databasePath: path.join(directory, 'owner.sqlite'), plugins: [teamPlugin] })
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })

        const asked = yield* Effect.exit(TeamRequests.requestToJoin({ kernel: b.kernel, url: owner.url, org: 'acme', note: 'let me in' }))
        assert.isTrue(Exit.isFailure(asked))
        assert.include(JSON.stringify(asked), 'members.request', 'the answer names the call, so the person knows what was refused')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
