import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** git in a fixture repository, as a fixed author with signing off: the output, trimmed; a failure stops the test. */
export const git = (cwd: string, ...args: ReadonlyArray<string>) => gitAt(undefined, cwd, args)

/** `at`: the commit time in epoch milliseconds, for a history that spans days. */
const gitAt = Effect.fn('checkout fixture git')(function* (at: number | undefined, cwd: string, args: ReadonlyArray<string>) {
  const date = at === undefined ? undefined : `${Math.floor(at / 1_000)} +0000`
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
          cwd,
          extendEnv: true,
          ...(date === undefined ? {} : { env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }),
          stdin: 'ignore',
        }),
      )
      const [code, output] = yield* Effect.all([handle.exitCode, handle.all.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
      if (Number(code) !== 0) return yield* Effect.die(new Error(`git ${args.join(' ')} exited ${code}: ${output}`))

      return output.trim()
    }),
  )
})

/**
 * A NOTREcode checkout behind its origin by `incoming` (oldest first), already fetched: what the Update panel, its status
 * chip and the fork card read instead of this repository, whose own state changes with every landing. Gone with the scope.
 */
export const behindCheckout = Effect.fn('checkout fixture behind')(function* (
  incoming: ReadonlyArray<string | { readonly message: string; readonly at: number }>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-checkout-' })
  const origin = path.join(root, 'origin')
  const checkout = path.join(root, 'notrecode')
  yield* fs.makeDirectory(origin)
  yield* git(origin, 'init', '--quiet', '--initial-branch=main')
  yield* fs.writeFileString(path.join(origin, 'README.md'), 'notrecode\n')
  yield* git(origin, 'add', '.')
  yield* git(origin, 'commit', '--quiet', '-m', 'chore: first revision')
  yield* git(root, 'clone', '--quiet', origin, checkout)
  for (const [index, revision] of incoming.entries()) {
    const { message, at } = typeof revision === 'string' ? { message: revision, at: undefined } : revision
    yield* fs.writeFileString(path.join(origin, `file-${index}.txt`), `${message}\n`)
    yield* git(origin, 'add', '.')
    yield* gitAt(at, origin, ['commit', '--quiet', '-m', message])
  }
  yield* git(checkout, 'fetch', '--quiet', 'origin', 'main')

  return checkout
})
