import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { CompositionForge } from '../../../tooling/composition/forge.ts'
import { contributedLoaders } from '../src/contributed-loaders.gen.ts'

/**
 * `dist/forge.json` is the manifest the shipped build writes beside its bundle (plans/work/composition.md chunk 4). This
 * reads the one a real `apps/cli/build.ts` wrote, so a build that stops writing it, writes it for another bundle, or ships
 * a command with no closure fails here rather than in a release.
 */
const root = new URL('../../../', import.meta.url)

const run = (command: string, args: ReadonlyArray<string>, options: { readonly cwd: string }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { ...options, extendEnv: true, stdin: 'ignore' }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { stdout, stderr, exitCode: Number(exitCode) }
    }),
  )

describe('the forge manifest the CLI build writes', () => {
  it.live(
    'describes the bundle beside it: the entry, every chunk by hash, and a known closure for every command',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const digest = yield* Digest.Digest
          const project = yield* path.fromFileUrl(root)
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-forge-manifest-' })
          const dist = path.join(scratch, 'dist')
          const built = yield* run('node', [path.join(project, 'apps/cli/build.ts'), '--out-dir', dist, '--no-binaries', '--no-web'], { cwd: project })
          assert.strictEqual(built.exitCode, 0, `the CLI build failed:\n${built.stdout}\n${built.stderr}`)

          const forge = Schema.decodeUnknownSync(Schema.fromJsonString(CompositionForge.Manifest))(yield* fs.readFileString(path.join(dist, 'forge.json')))
          const entry = yield* fs.readFile(path.join(dist, 'notre.mjs'))
          assert.strictEqual(forge.entry.file, 'notre.mjs')
          assert.strictEqual(forge.entry.bytes, entry.length)
          assert.strictEqual(forge.entry.sha256, yield* digest.digestHex(Digest.sha256, entry))
          for (const chunk of forge.chunks) assert.isTrue(yield* fs.exists(path.join(dist, chunk.file)), `${chunk.file} is in forge.json but not in dist/`)

          assert.deepStrictEqual(
            forge.commands.map(row => row.command),
            [...contributedLoaders.keys()],
          )
          const unknown = forge.commands.filter(row => row.closure.status === 'unknown')
          assert.deepStrictEqual(unknown, [], 'every shipped command resolves to a chunk')
          // A command's closure always carries its own package: the plugin that declared it.
          for (const row of forge.commands) if (row.closure.status === 'known') assert.include(row.closure.packages, row.package, `notre ${row.command}`)
          assert.strictEqual(forge.distribution.profile, 'standard')
        }),
      ).pipe(Effect.provide([NodeServices.layer, Digest.layerWebCrypto])),
    // One real rolldown build of the CLI (about 2 s on an M4, more on a loaded CI runner).
    60_000,
  )
})
