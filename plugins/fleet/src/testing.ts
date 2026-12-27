import { Effect, FileSystem, Path } from 'effect'
import { type CoordinatorOptions, makeCoordinator } from './coordinator.ts'
import type { HostToolPlaces } from './host-tools-read.ts'
import { hostedFleetPlugin, type HostedFleetOptions } from './plugin.ts'

/**
 * The free-disk floor a test coordinator applies: 1 MiB. A test worker reports the free disk of its temporary home,
 * and CI and agent hosts often mount `/tmp` as a tmpfs (a CI host: 7.8 GB, half of it used by other runs), under the
 * 8 GiB production default: every worker was refused with PlacementFailed and 30 cases went red on main (2026-12-09).
 * A case about the floor itself passes its own value, which wins.
 */
const testFloorMb = 1

/** `makeCoordinator` for tests: the test floor unless the case names its own. */
export const makeTestCoordinator = (options: CoordinatorOptions) => makeCoordinator({ minFreeDiskBytes: testFloorMb * 1024 * 1024, ...options })

/** `hostedFleetPlugin` for tests: the test floor unless the case names its own. */
export const hostedTestFleetPlugin = (options: HostedFleetOptions) => hostedFleetPlugin({ minFreeDiskMb: testFloorMb, ...options })

const versions = { node: 'v24.22.3', pnpm: '12.23.0', git: 'git version 2.56.0', jj: 'jj 0.47.1' }

/**
 * A fleet machine's tools in a temporary directory, for `runWorker`'s `toolPlaces`: programs that print one version, and
 * where its runs, gates and browsers live. Its jj is one release behind 0.48.0, and it has no flock and no bun.
 */
export const makeToolMachine = Effect.fn('fleet tool machine fixture')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-tools-' })
  const places: HostToolPlaces = {
    searchPath: path.join(root, 'bin'),
    testRuns: path.join(root, 'runs'),
    gateLock: path.join(root, 'gate.lock'),
    gateShards: path.join(root, 'gate-shards'),
    browsers: [path.join(root, 'browsers')],
  }
  const program = (tool: string, body: string) =>
    Effect.andThen(fs.writeFileString(path.join(places.searchPath, tool), `#!/bin/sh\n${body}\n`), fs.chmod(path.join(places.searchPath, tool), 0o755))
  yield* fs.makeDirectory(places.searchPath)
  yield* fs.makeDirectory(path.join(root, 'browsers', 'chromium-1255'), { recursive: true })
  yield* Effect.forEach(Object.entries(versions), ([tool, line]) => program(tool, `echo '${line}'`), { discard: true })
  yield* program('perl', 'exit 0')
  const mark = (file: string, text: string) => Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, text))

  return { root, places, program, mark, fs, path }
})
