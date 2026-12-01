import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@maocode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The trusted-worker lane: a Linux worker holding a reviewed checkout runs a check or the unit project, and the pass it
 * earns is a signed entry the next machine — the land, or another worker — reads back through the shared store, because
 * the tree, the platform and the installed toolchain are the same and the key hashes exactly those.
 *
 * Every "machine" below is a real `git worktree` of this repository at a reviewed SHA, with the same toolchain (its
 * `node_modules` symlinked to this checkout's installed tree, so keys hash the same lock file), its own home, its own
 * local store and its own signing key. A marker file *outside* the tree counts the lines a gate's own process wrote, so
 * "machine B did not rerun" is a fact about a process, not a line this tool printed about itself. The remote is the real
 * loopback `/v8/artifacts` route the server profile mounts, so the wire API under test is the product's own.
 *
 * The checkout root is the one thing a fixture cannot borrow: `tooling/cache/worker.ts` derives it from its own location
 * the way a provisioned worker does, which is why the two checks (`typecheck`, `fmt`) are driven through the program the
 * launcher runs, with the fixture's own gate list in place of the repository's static gates (those take minutes on a full
 * checkout; the key, the store, the trust and the receipt are the same either way).
 */

const layer = Layer.mergeAll(NodeServices.layer, layerNode)

/** `tooling/cache/test` → `tooling/cache` → `tooling` → the repository root, as `tooling/test-leaks` reads it. */
const repository = [import.meta.dirname, '..', '..', '..'].join('/')

interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** One child process, its exit code and both streams, waiting on signals rather than time. */
const command = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.command, [...input.args], {
          cwd: input.cwd,
          env: input.env,
          extendEnv: true,
          stdin: 'ignore',
        }),
      )
      const [code, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )
      return { code: Number(code), stdout, stderr } satisfies Ran
    }),
  )

const git = (cwd: string, args: ReadonlyArray<string>) => command({ command: 'git', args, cwd })

/**
 * Every installed `node_modules` this checkout has, symlinked into the worktree: resolution starts at the importing
 * file's own directory, so a package directory without one cannot load its dependencies. They are ignored files, so the
 * worktree stays clean and no key sees them.
 */
const mirrorInstalled = (input: { readonly root: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const visit = (relative: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const directory = relative === '' ? repository : path.join(repository, relative)
        const entries = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => [] as Array<string>))
        for (const entry of entries) {
          const child = relative === '' ? entry : `${relative}/${entry}`
          const installed = path.join(repository, child)
          if (entry === 'node_modules') {
            const target = path.join(input.root, child)
            if (!(yield* fs.exists(target))) yield* fs.symlink(installed, target)
            continue
          }
          if (entry.startsWith('.') || child.split('/').length > 4) continue
          const directory = yield* fs
            .stat(installed)
            .pipe(
              Effect.map(info => info.type === 'Directory'),
              Effect.orElseSucceed(() => false),
            )
          if (directory) yield* visit(child)
        }
      })
    yield* visit('')
  })

/** The one unit file a fixture's narrowed project holds, so `vitest --project unit` is seconds, not the whole suite. */
const lane = 'tooling/cache/test/fixture/lane.test.ts'

/**
 * The fixture project: the same Vitest the repository pins, with one project narrowed to the fixture file. Everything
 * else about the worktree — the lock file, the version, the platform — is the repository's, so a key it computes is the
 * key the same tree computes anywhere.
 */
const projectOf = (file: string) => `import { defineConfig } from 'vitest/config'

export default defineConfig({
  cacheDir: 'node_modules/.vitest',
  test: {
    isolate: false,
    projects: [{ test: { name: 'unit', include: ['${file}'] } }],
  },
})
`

export interface Checkout {
  /** The absolute checkout root, what the worker requires its launcher's location to resolve to. */
  readonly root: string
  /** The reviewed full Git SHA this tree is at, clean. */
  readonly sha: string
  /** This machine's home: its local store and its 0600 signing key live here, never in the tree. */
  readonly home: string
  readonly store: string
  readonly marker: string
}

const at = (input: { readonly base: string; readonly files: Readonly<Record<string, string>>; readonly name: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-worker-' })
    yield* git(repository, ['worktree', 'add', '--detach', root, input.base])
    yield* Effect.addFinalizer(() =>
      git(repository, ['worktree', 'remove', '--force', root]).pipe(
        Effect.andThen(git(repository, ['worktree', 'prune'])),
        Effect.ignore,
      ),
    )
    yield* mirrorInstalled({ root })
    for (const [file, text] of Object.entries(input.files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), text)
    }
    yield* git(root, ['add', '-A'])
    yield* git(root, ['-c', 'user.email=worker@maocode', '-c', 'user.name=worker', 'commit', '-qm', input.name])
    const head = yield* git(root, ['rev-parse', 'HEAD'])
    return { root, sha: head.stdout.trim() }
  })

/** A checkout at one reviewed SHA, with its own home beside the tree and a marker no gate input contains. */
const checkout = (input: { readonly base: string; readonly files: Readonly<Record<string, string>>; readonly name: string; readonly machine: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const reviewed = yield* at(input)
    const home = yield* fs.makeTempDirectoryScoped({ prefix: `maocode-${input.machine}-` })
    const marker = path.join(home, 'runs.txt')
    return { ...reviewed, home, store: path.join(home, 'task-cache'), marker } satisfies Checkout
  })

/** The cache CLI's own environment for this machine: its local store, its key file, and the shared remote. */
const environmentOf = (input: { readonly checkout: Checkout; readonly url?: string; readonly token?: string }) => ({
  MAOCODE_CACHE_DIR: input.checkout.store,
  MAOCODE_CACHE_SIGNER_FILE: `${input.checkout.home}/signer.json`,
  ...(input.url === undefined ? {} : { MAOCODE_CACHE_URL: input.url, MAOCODE_CACHE_TOKEN: input.token ?? '' }),
})

const entriesIn = (store: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (!(yield* fs.exists(store))) return 0
    const first = yield* fs.readDirectory(store).pipe(Effect.orElseSucceed(() => [] as Array<string>))
    let count = 0
    for (const directory of first) {
      const files = yield* fs.readDirectory(path.join(store, directory)).pipe(Effect.orElseSucceed(() => [] as Array<string>))
      count += files.filter(file => file.endsWith('.json')).length
    }
    return count
  })

describe('a unit run nothing proved', () => {
  it.effect(
    'exits nonzero on an unhandled error and stores no pass, even though every assertion passed',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machine = yield* checkout({
            base: (yield* git(repository, ['rev-parse', 'HEAD'])).stdout.trim(),
            name: 'an unhandled error',
            machine: 'vibe-linux-u',
            files: {
              'vitest.config.ts': projectOf(lane),
              [lane]: `import { expect, test } from 'vitest'

void Promise.reject(new Error('an unhandled error must never be cached'))

test('passing assertions', () => {
  expect(1 + 1).toBe(2)
})
`,
            },
          })
          const ran = yield* command({
            command: 'node',
            args: ['tooling/cache/main.ts', 'vitest', '--project', 'unit', '--trust', 'signed'],
            cwd: machine.root,
            env: environmentOf({ checkout: machine }),
          })
          // The exit status alone proves little: Vitest also sets `process.exitCode` when it reports an unhandled error,
          // so the tool can look right by accident. What the verdict must carry is its own count, which is what the
          // report and the exit rule both read.
          assert.strictEqual(ran.code, 1, `a run with an unhandled error must not exit 0:\n${ran.stdout}\n${ran.stderr}`)
          assert.include(ran.stdout, '"unhandled":1', 'the run reports how many unhandled errors it hit')
          assert.include(ran.stdout, '"stored":0')
          assert.strictEqual(yield* entriesIn(machine.store), 0, 'an unhandled error stores no pass')
        }).pipe(Effect.provide(layer)),
      ),
    240_000,
  )
})
