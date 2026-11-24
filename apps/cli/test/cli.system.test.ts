import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const root = new URL('../../../', import.meta.url)

/** Runs a Node child and collects both streams and the exit code; the claim is about the built artifact, not semantics. */
const node = (args: ReadonlyArray<string>, options: { readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('node', [...args], { cwd: options.cwd, env: options.env, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode }
      }),
    )
  })

describe('mao bundle', () => {
  it.live(
    'builds dist/mao.mjs, runs `ops --json` from it, and keeps plugin-load warnings on stderr',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = yield* path.fromFileUrl(root)
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cli-bundle-' })
          // The test owns its bundle (`--out-dir`), so it never races another build writing `apps/cli/dist`.
          const dist = path.join(home, 'dist')

          const built = yield* node([path.join(project, 'apps/cli/build.ts'), '--out-dir', dist], { cwd: project, env: {} })
          assert.strictEqual(built.exitCode, 0, built.stderr)
          assert.isTrue(yield* fs.exists(path.join(dist, 'mao.mjs')))
          assert.isTrue(yield* fs.exists(path.join(dist, 'chunks')), 'dynamic imports are separate chunks, so lazy commands stay lazy')

          const ran = yield* node([path.join(dist, 'mao.mjs'), 'ops', '--json'], {
            cwd: project,
            env: { MAOCODE_HOME: home, MAOCODE_PROJECT: project },
          })
          assert.strictEqual(ran.exitCode, 0, ran.stderr)
          assert.include(ran.stdout, '"id": "threads.create"')
          assert.include(ran.stdout, '"id": "runs.start"')
          assert.include(ran.stdout, '"id": "agent.run"')

          // A plugin file that does not parse makes the plugin host keep the previous generation and the runtime log a
          // warning. Diagnostics belong on stderr: stdout is the command's result, so JSON stays decodable.
          const pluginHome = path.join(home, 'with-broken-plugin')
          yield* fs.makeDirectory(path.join(pluginHome, 'plugins'), { recursive: true })
          yield* fs.writeFileString(path.join(pluginHome, 'plugins', 'broken.plugin.ts'), 'export default {\n')
          const brokenEnv = { MAOCODE_HOME: pluginHome, MAOCODE_PROJECT: project }
          const Listed = Schema.Array(Schema.Struct({ id: Schema.String }))

          const ops = yield* node([path.join(dist, 'mao.mjs'), 'ops', '--json'], { cwd: project, env: brokenEnv })
          assert.strictEqual(ops.exitCode, 0, ops.stderr)
          const registry = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Listed))(ops.stdout)
          assert.include(
            registry.map(operation => operation.id),
            'threads.create',
          )

          // The command that boots the plugin host: its result is JSON, its warning is a stderr diagnostic.
          const listed = yield* node([path.join(dist, 'mao.mjs'), 'op', 'run', 'threads.list'], { cwd: project, env: brokenEnv })
          assert.strictEqual(listed.exitCode, 0, listed.stderr)
          yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(Schema.Unknown) })))(listed.stdout)
          assert.notInclude(listed.stdout, 'plugin files were not loaded')
          assert.include(listed.stderr, 'plugin files were not loaded')
          assert.include(listed.stderr, 'Fix the plugin file')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // Bundles every plugin with rolldown, then starts four Node processes.
    120_000,
  )
})
