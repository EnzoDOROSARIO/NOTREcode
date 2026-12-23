import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { artifactsPlugin } from '@notrecode/artifacts'
import { makeDropPlugin, type DropPluginOptions } from '@notrecode/drop'
import { dropNotificationKinds } from '@notrecode/drop/notification'
import { makeInboxPlugin } from '@notrecode/inbox'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { type Plugin } from '@notrecode/kernel/plugin'
import { makeMembersPlugin } from '@notrecode/members'
import { membersAdd, orgsCreate, threadsShare } from '@notrecode/members/contracts'
import { makeParticipantsPlugin } from '@notrecode/participants'
import { runsPlugin } from '@notrecode/runs'
import { layerEnvSecrets } from '@notrecode/runtime-contracts/secrets'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { ConfigProvider, Context, Effect, FileSystem, Layer, Path } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * A real kernel: real SQLite, real threads, members, participants, inbox, artifacts and drop. Nothing is mocked; the
 * only fixtures are the host seams (a scratch directory and the environment the `Secrets` layer reads), so a test proves
 * what the runtime loads.
 */

export const as = (id: string, kind: 'human' | 'agent' = 'human'): Invocation => ({
  participant: { id, kind },
  scope: {},
  correlationId: `corr-${id}`,
})

/** `root` owns the installation; the others reach it as themselves. */
export const root = as('root')
export const alice = as('alice')
export const bob = as('bob')
export const carol = as('carol')
/** Known to no thread: the recipient a send must never reach. */
export const dave = as('dave')
export const claude = as('claude', 'agent')

export interface DropKernelOptions {
  readonly drop?: DropPluginOptions
  /** Environment the runtime `Secrets` layer reads: `NOTRECODE_SECRET_DROP_KEY` for the installation key. */
  readonly env?: Record<string, string>
  readonly extra?: ReadonlyArray<Plugin<never>>
}

export const createThread = (kernel: KernelShape, who: Invocation = root, title = 'Fix login') =>
  kernel.invoke(threadsCreate, { title }).pipe(withInvocation(who))

/** Membership on, with the people the drop tests authorize: bob and carol are viewers, claude is an agent member. */
export const setupMembers = (kernel: KernelShape) =>
  Effect.gen(function* () {
    yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
    yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(withInvocation(root))
    yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'carol', role: 'viewer' }).pipe(withInvocation(root))
    yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'claude', role: 'member' }).pipe(withInvocation(root))
  })

export const shareThread = (
  kernel: KernelShape,
  who: Invocation,
  thread: string,
  withParticipant: string,
  rights: ReadonlyArray<'read' | 'queue' | 'steer' | 'approve' | 'manage'> = ['read', 'queue'],
) => kernel.invoke(threadsShare, { thread, with: withParticipant, rights }).pipe(withInvocation(who))

/** A scratch directory (the artifacts store) plus a fresh SQLite file per test, both removed with the test scope. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-drop-' })
})

/** The scratch paths a test may need, built once with the layer so every plugin shares one database. */
class DropFixture extends Context.Service<DropFixture, { readonly dir: string; readonly database: string; readonly artifactsDir: string }>()(
  'drop-test/fixture',
) {}

export const dropServices = (options: DropKernelOptions = {}) =>
  Layer.unwrap(
    Effect.map(
      Effect.gen(function* () {
        const dir = yield* scratch
        const path = yield* Path.Path

        const database = path.join(dir, 'drop.db')
        const secrets = layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))))
        const artifactsDir = path.join(dir, 'artifacts')
        return {
          layers: Layer.mergeAll(
            NodeServices.layer,
            SqlitePlatform.node({ filename: database }),
            secrets,
            Layer.succeed(DropFixture, { dir, database, artifactsDir }),
          ),
        }
      }),
      made => made.layers,
    ),
  ).pipe(Layer.provide(NodeServices.layer))

/** Builds the kernel with the services a test provides; the caller keeps the layer alive for the whole test. */
export const dropKernel = (options: DropKernelOptions = {}) =>
  Effect.gen(function* () {
    const fixture = yield* DropFixture
    const plugins = [
      threadsPlugin,
      makeParticipantsPlugin(),
      makeMembersPlugin({ owners: ['root'] }),
      runsPlugin(),
      // The kinds this writer publishes, registered by the center that stores them.
      makeInboxPlugin({ notificationKinds: [...dropNotificationKinds] }),
      artifactsPlugin({ root: fixture.artifactsDir, baseDir: fixture.dir, expose: false, localParticipant: root.participant }),
      makeDropPlugin(options.drop ?? {}),
      ...(options.extra ?? []),
    ]
    const kernel = yield* makeKernelWithBus(plugins)
    // Members and participants each migrate lazily on a first call, and on this base two such first calls racing inside
    // one members operation make the second transaction fail. Warm both stores in sequence, then the tests exercise
    // what they are about; the race itself is a repo-wide defect outside this plugin, reported with this chunk.
    yield* kernel.invokeEncoded('participants.resolve', { ids: [] }).pipe(withInvocation(root))
    yield* kernel.invokeEncoded('members.me', {}).pipe(withInvocation(root))

    return kernel
  })

/** The raw table rows, read on a second connection to the same file, so a test proves a sentinel never reached storage. */
export const rowsIn = (table: 'drops' | 'drop_keys' | 'drop_events') =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql<ReadonlyArray<unknown>>`SELECT * FROM ${sql.literal(table)}`
  })
