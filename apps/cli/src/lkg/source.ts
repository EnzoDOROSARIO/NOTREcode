import { Effect, FileSystem, Option, Path } from 'effect'
import { capture } from './process.ts'
import type { LkgSource } from './store.ts'

const buildScript = 'apps/cli/build.ts'

/** The nearest directory at or above `start` that holds the CLI's build script. */
const checkoutAbove = (start: string): Effect.Effect<Option.Option<string>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (yield* fs.exists(path.join(start, buildScript))) return Option.some(start)

    const parent = path.dirname(start)
    return parent === start ? Option.none() : yield* checkoutAbove(parent)
  })

/**
 * The checkout to build from: `--source`, else the one this module runs from (sources), else the working directory's.
 * A bundled `notre` lives outside any checkout, so it finds one through the working directory only.
 */
const findCheckout = (explicit: Option.Option<string>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    if (Option.isSome(explicit)) return yield* checkoutAbove(path.resolve(explicit.value))
    const here = yield* path.fromFileUrl(new URL('.', import.meta.url)).pipe(Effect.option)
    const fromModule = Option.isSome(here) ? yield* checkoutAbove(here.value) : Option.none<string>()

    return Option.isSome(fromModule) ? fromModule : yield* checkoutAbove(path.resolve('.'))
  })

/**
 * Which revision a checkout is at. `--ignore-working-copy` reads jj's last snapshot without taking a new one, so
 * recording provenance never writes to the repository.
 */
const describeCheckout = (directory: string) =>
  Effect.gen(function* () {
    const jj = yield* capture({
      command: 'jj',
      args: ['--no-pager', '--color=never', '--ignore-working-copy', 'log', '-r', '@', '--no-graph', '-T', 'change_id ++ " " ++ commit_id'],
      cwd: directory,
      timeout: '10 seconds',
    })
    const [changeId, commitId] = jj.stdout.trim().split(' ')
    if (jj.exitCode === 0 && changeId !== undefined && commitId !== undefined) return { directory, vcs: 'jj', changeId, commitId } satisfies LkgSource
    const git = yield* capture({ command: 'git', args: ['rev-parse', 'HEAD'], cwd: directory, timeout: '10 seconds' })

    if (git.exitCode === 0) return { directory, vcs: 'git', changeId: null, commitId: git.stdout.trim() } satisfies LkgSource
    return { directory, vcs: null, changeId: null, commitId: null } satisfies LkgSource
  })

/** `node apps/cli/build.ts --out-dir <dist>`: the same build as the release, written into the candidate's staging. */
const buildCandidate = (options: { readonly checkout: string; readonly node: string; readonly dist: string; readonly binaries: boolean }) =>
  Effect.flatMap(Effect.service(Path.Path), path =>
    capture({
      command: options.node,
      args: [path.join(options.checkout, buildScript), '--out-dir', options.dist, ...(options.binaries ? [] : ['--no-binaries'])],
      cwd: options.checkout,
      timeout: '5 minutes',
    }),
  )

/** The NOTREcode checkout a candidate is built from: where it is, which revision, and the build. */
export class Checkout {
  static readonly find = findCheckout
  static readonly describe = describeCheckout
  static readonly build = buildCandidate
}
