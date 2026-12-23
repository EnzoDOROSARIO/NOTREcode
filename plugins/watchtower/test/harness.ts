import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** A fresh temp directory, removed with the test's scope. */
export const temporaryDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.makeTempDirectoryScoped()
})

/** A fresh SQLite file for the whole test: kernels built in the test share it, and it closes with the test. */
export const database = Layer.unwrap(Effect.map(temporaryDirectory, directory => SqlitePlatform.node({ filename: `${directory}/watchtower.db` })))

/** Copies a fixture project into `target`, so a test can edit it between scans. */
export const copyFixture = (name: string, target: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.copy(yield* fixturePath(name), target)

    return target
  })

export const fixturePath = (name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* path.fromFileUrl(new URL(`./fixtures/${name}`, import.meta.url))
  })

/** Runs `git` for a fixture repository, isolated from the user's git configuration (signing, hooks, aliases). */
export const gitIn = (options: { readonly cwd: string; readonly configFile: string }) => (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('git', args, {
          cwd: options.cwd,
          env: {
            PATH: globalThis.process?.env.PATH,
            HOME: options.cwd,
            GIT_CONFIG_GLOBAL: options.configFile,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_AUTHOR_NAME: 'Fixture',
            GIT_AUTHOR_EMAIL: 'fixture@example.test',
            GIT_COMMITTER_NAME: 'Fixture',
            GIT_COMMITTER_EMAIL: 'fixture@example.test',
          },
          extendEnv: false,
          stdin: 'ignore',
        }),
      )
      const exitCode = yield* handle.exitCode
      if (Number(exitCode) !== 0) return yield* Effect.die(`git ${args.join(' ')} exited ${exitCode} in ${options.cwd}`)
    }),
  )
