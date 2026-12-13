import { assert, describe, it } from '@effect/vitest'
import { localParticipant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { fsApplyPatch } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { runWorker } from '../src/worker.ts'
import { makeWorkspacePlacements, WorkspacePlacements } from '../src/workspace-operations.ts'
import { live, makeWorkspace } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * A placed workspace refuses the operations it does not route, and the refusal has to name a recovery a person can
 * actually run: the worker holding the workspace, and a `notre` command the CLI carries. The table is generated from the
 * rows a plugin declares in its manifest (`apps/cli`'s own test proves the table carries them), so the manifest is the
 * list of commands a hint may name.
 */

const PluginManifest = Schema.Struct({
  notrecode: Schema.Struct({ cli: Schema.Array(Schema.Struct({ path: Schema.Array(Schema.String) })) }),
})

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginManifest))

/** The `notre` command paths this plugin declares, as the words after `notre`. */
const declaredPaths = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const manifest = yield* decodeManifest(yield* fs.readFileString(yield* path.fromFileUrl(new URL('../package.json', import.meta.url))))

  return manifest.notrecode.cli.map(row => row.path)
})

/** Every `notre …` command a hint names, as the words after `notre`. A hint names one in backticks, as a person would type it. */
const namedCommands = (hint: string): ReadonlyArray<ReadonlyArray<string>> =>
  [...hint.matchAll(/`notre ([^`]+)`/gu)].flatMap(match => (match[1] === undefined ? [] : [match[1].split(' ')]))

/** Whether one named command is a path the plugin declares: the words match a row, and the rest are its args and flags. */
const declared = (paths: ReadonlyArray<ReadonlyArray<string>>, command: ReadonlyArray<string>) =>
  paths.some(row => row.every((word, index) => command[index] === word))

/** One thread's call: a placement is found by the thread the call names, as every tool call at home is. */
const asThread = <A, E, R>(thread: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(withInvocation({ participant: localParticipant, scope: { thread }, correlationId: `placement-hint-${thread}` }))

/** A coordinator, the kernel and one real worker holding a placed workspace for thread-a. */
const placedCluster = Effect.gen(function* () {
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const placements = yield* makeWorkspacePlacements({ coordinator })
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const localRoot = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-placement-hint-home-' })
  const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-placement-hint-workers-' })
  const services = yield* Layer.build(Layer.mergeAll(Workspace.layer(localRoot), ShellJobs.layer, Layer.succeed(WorkspacePlacements, placements)))
  const kernel: KernelShape = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator })]).pipe(Effect.provide(services))
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  yield* Effect.forkScoped(
    Effect.scoped(
      runWorker({
        url: enrollment.url,
        token: enrollment.token,
        workerId: 'worker-1',
        homeDirectory: path.join(homes, 'worker-1'),
        slots: 1,
      }),
    ),
  )
  yield* coordinator.awaitWorker('worker-1')
  const source = yield* makeWorkspace([])
  const snapshot = yield* takeSnapshot(source.root)
  yield* placements.place({ workspaceId: 'ws-a', workerId: 'worker-1', epoch: 1, snapshot, thread: 'thread-a' })

  return { kernel }
})

describe('a placed workspace names a recovery that runs', () => {
  // 20 s: a real worker over a loopback WebSocket and one real upload, as the workspace-worker test does.
  it.live(
    'the refusal names the worker that holds it and a notre command the CLI carries, and no flag it does not take',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* placedCluster
          const refused = yield* Effect.flip(asThread('thread-a', cluster.kernel.invoke(fsApplyPatch, { patch: '*** Begin Patch\n*** End Patch\n' })))
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          // A refusal with no hint is the dead end the rule forbids.
          const hint = refused.hint ?? ''
          assert.notStrictEqual(hint, '')

          // `fleet.drain` takes `{ workerId, timeoutMs }` and disconnects the worker; it moves nothing, so a hint that
          // offers `--to` names a flag that does not exist and a move that never happens.
          assert.notInclude(hint, '--to')
          assert.notMatch(hint, /fleet\.drain/u)

          // The workspace is held by the worker, and the person is told which one.
          assert.include(hint, 'worker-1')

          // The one next step is a command this plugin declares, so `notre` parses it instead of failing as a typo.
          const paths = yield* declaredPaths
          const commands = namedCommands(hint)
          assert.isAtLeast(commands.length, 1)
          for (const command of commands)
            assert.isTrue(declared(paths, command), `the hint names \`notre ${command.join(' ')}\`, which this plugin declares no row for`)
        }),
      ),
    20_000,
  )
})
