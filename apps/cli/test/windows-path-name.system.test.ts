import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

/**
 * A `notre` started from PowerShell or cmd.exe sees its search path named `Path`, not `PATH`: Effect's `Config` reads a
 * copy of the environment, where names are case-sensitive, so no CLI was found on PATH and the web UI listed Claude Code
 * as not installed, with no model to pick. The CLI entry keeps one spelling (`apps/cli/src/main.ts`). Windows only: the
 * names are case-sensitive everywhere else, where `Path` is another variable.
 */
const windows = globalThis.process.platform === 'win32'

/** The part of `notre harness versions --json` this test reads, decoded once at the process boundary. */
const VersionRows = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ provider: Schema.String, installedState: Schema.String, resolvedPath: Schema.optionalKey(Schema.String) })),
)

describe.runIf(windows)('a notre started from PowerShell', () => {
  // One real `notre` start from source (a few seconds on a loaded machine).
  it.live(
    'finds a CLI on a search path spelled Path',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-path-name-' })
          const bin = path.join(root, 'bin')
          yield* fs.makeDirectory(bin)
          // A real program standing in for Claude Code: found on PATH is the claim, its `--version` may fail.
          yield* fs.copyFile(path.join(globalThis.process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'whoami.exe'), path.join(bin, 'claude.exe'))
          const env: Record<string, string> = {}
          for (const [name, value] of Object.entries(globalThis.process.env))
            if (value !== undefined && name.toUpperCase() !== 'PATH' && name.toUpperCase() !== 'HOME') env[name] = value
          env['Path'] = `${bin};${globalThis.process.env['SystemRoot'] ?? 'C:\\Windows'}\\System32`
          env['NOTRECODE_HOME'] = path.join(root, 'home')
          env['NOTRECODE_SHARED_SERVER'] = 'off'
          const main = yield* path.fromFileUrl(new URL('../src/main.ts', import.meta.url))
          const child = yield* ChildProcess.make(globalThis.process.execPath, [main, 'harness', 'versions', '--json'], {
            env,
            extendEnv: false,
            stdin: 'ignore',
          })
          const [exitCode, stdout] = yield* Effect.all([child.exitCode, Stream.mkString(Stream.decodeText(child.stdout))], { concurrency: 'unbounded' })
          assert.strictEqual(Number(exitCode), 0, stdout)
          const rows = yield* Schema.decodeUnknownEffect(VersionRows)(stdout)
          const claude = rows.find(row => row.provider === 'claude')
          assert.notStrictEqual(claude?.installedState, 'missing', stdout)
          assert.strictEqual(claude?.resolvedPath, path.join(bin, 'claude.exe'))
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
