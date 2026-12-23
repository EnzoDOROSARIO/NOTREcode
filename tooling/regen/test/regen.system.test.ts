import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { generated } from '../generated.ts'

/** `node tooling/regen/main.ts [...args]`: its exit code and its output. */
const regen = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const repo = path.resolve(import.meta.dirname, '..', '..', '..')
      const main = path.join(repo, 'tooling', 'regen', 'main.ts')
      const handle = yield* spawner.spawn(ChildProcess.make(host.execPath, [main, ...args], { cwd: repo, stdin: 'ignore' }))
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })

      return { code: yield* handle.exitCode, output: `${stdout}${stderr}` }
    }),
  )

// One fixture file, not the repository: a cold whole-repository check outlasts any sane limit on a busy host. The cache,
// the incremental state and the machine lock are this test's own, so it neither waits for another typecheck nor
// overwrites this checkout's verdict.
describe('typecheck cache', () => {
  it.live(
    'does not skip compiler flags after a green default run',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const repo = path.resolve(import.meta.dirname, '..', '..', '..')
        const store = path.join(repo, 'node_modules', '.cache')
        yield* fs.makeDirectory(store, { recursive: true })
        const scratch = yield* fs.makeTempDirectoryScoped({ directory: store, prefix: 'typecheck-flags-' })
        const env = {
          NOTRECODE_GATE_CACHE_DIR: path.relative(repo, path.join(scratch, 'gates')),
          NOTRECODE_TYPECHECK_LOCK_DIR: path.join(scratch, 'lock'),
          NOTRECODE_TYPECHECK_STATE_DIR: path.join(scratch, 'state'),
        }
        const run = (args: ReadonlyArray<string>) =>
          Effect.scoped(
            Effect.gen(function* () {
              const command = [path.join(repo, 'tooling', 'typecheck', 'main.ts'), '--include', 'tooling/typecheck/test/fixtures/one-file', ...args]
              const handle = yield* spawner.spawn(ChildProcess.make(host.execPath, command, { cwd: repo, env, extendEnv: true, stdin: 'ignore' }))
              const output = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
                concurrency: 2,
              })

              return { code: yield* handle.exitCode, output: output.join('') }
            }),
          )
        const first = yield* run([])
        assert.strictEqual(first.code, 0, first.output)
        const again = yield* run([])
        assert.include(again.output, 'typecheck: skipped', 'the green verdict is cached')
        const flagged = yield* run(['--', '--definitely-invalid-flag'])
        assert.strictEqual(flagged.code, 1, flagged.output)
        assert.include(flagged.output, 'TS5023')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})

describe('regen', () => {
  it.live('never reuses scratch-only fingerprints for checks run from the checkout', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-regen-cache-' })
      const first = yield* regen(['--root', scratch, '--only', 'pnpm-lock', '--check'])
      const second = yield* regen(['--root', scratch, '--only', 'pnpm-lock', '--check'])
      assert.strictEqual(first.code, 0, first.output)
      assert.strictEqual(second.code, 0, second.output)
      assert.notInclude(second.output, 'skipped')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // `--check` compares the tree with a fresh boot of the same generator: no VCS, no cache, no other gate state. A scratch
  // root with no `.git` or `.jj` is therefore current when it holds the files this checkout's source produces, and a write
  // into it keeps it current (2026-12-08: false stales on rsynced copies were read as VCS dependence).
  it.live(
    'a scratch tree with no VCS reports the boot-generated files current, before and after a write',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const checkout = path.resolve(import.meta.dirname, '..', '..', '..')
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-regen-novcs-' })
        const names = ['packages/sdk', 'cli-exposed']
        for (const file of generated.filter(entry => names.includes(entry.name)).flatMap(entry => entry.paths)) {
          yield* fs.makeDirectory(path.dirname(path.join(scratch, file)), { recursive: true })
          yield* fs.copyFile(path.join(checkout, file), path.join(scratch, file))
        }
        const only = names.flatMap(name => ['--only', name])
        const copied = yield* regen(['--root', scratch, ...only, '--check'])
        assert.strictEqual(copied.code, 0, copied.output)
        const written = yield* regen(['--root', scratch, ...only])
        assert.strictEqual(written.code, 0, written.output)
        const after = yield* regen(['--root', scratch, ...only, '--check'])
        assert.strictEqual(after.code, 0, after.output)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    180_000,
  )

  // A full registry collection boots the real `notre` once with every built-in on: seconds, not the 2 s a pure test gets.
  // The expected pages come from the generator itself, in a second scratch tree: `docs/reference` is gitignored and a
  // fresh checkout has none, so comparing against the worktree would only prove what a docs build left behind.
  it.live(
    'replaces a file holding jj conflict markers with the page generated from source',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const source = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-regen-source-' })
        const fromSource = yield* regen(['--root', source, '--only', 'docs/reference'])
        assert.strictEqual(fromSource.code, 0, fromSource.output)
        const expected = new Map<string, string>()
        for (const page of ['operations.md', 'commands.md', 'config.md'])
          expected.set(page, yield* fs.readFileString(path.join(source, 'docs', 'reference', page)))

        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-regen-conflict-' })
        const target = path.join(scratch, 'docs', 'reference', 'operations.md')
        yield* fs.makeDirectory(path.dirname(target), { recursive: true })
        yield* fs.writeFileString(
          target,
          [
            '# Operations',
            '',
            '<<<<<<< Conflict 1 of 1',
            '%%%%%%% Changes from base to side #1',
            '-604 operations; 480 exposed on every channel.',
            '+++++++ Contents of side #2',
            '+606 operations; 482 exposed on every channel.',
            '>>>>>>> Conflict 1 of 1 ends',
            '',
          ].join('\n'),
        )
        const result = yield* regen(['--root', scratch, '--only', 'docs/reference/operations.md'])
        assert.strictEqual(result.code, 0, result.output)
        assert.match(result.output, /docs\/reference: regenerated .*docs\/reference\/operations\.md/u)
        assert.strictEqual(yield* fs.readFileString(target), expected.get('operations.md'), 'the page is regenerated from the registry, not merged')
        for (const page of ['commands.md', 'config.md'])
          assert.strictEqual(yield* fs.readFileString(path.join(scratch, 'docs', 'reference', page)), expected.get(page), page)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )

  // The same registry boot as above, in check mode, on a file git carries: the reference pages are gitignored and
  // every docs build rewrites them, so `check` never diffs them (`docs/src/main.ts` `staleTracked`).
  it.live(
    '--check fails on a stale generated file and names it with the command that regenerates it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const checkout = path.resolve(import.meta.dirname, '..', '..', '..')
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-regen-stale-' })
        const target = path.join(scratch, 'packages', 'sdk', 'src', 'generated', 'operations.ts')
        yield* fs.makeDirectory(path.dirname(target), { recursive: true })
        yield* fs.copyFile(path.join(checkout, 'packages', 'sdk', 'src', 'generated', 'operations.ts'), target)
        yield* fs.writeFileString(target, `${yield* fs.readFileString(target)}\n// hand edit\n`)

        const result = yield* regen(['--root', scratch, '--only', 'packages/sdk', '--check'])
        assert.strictEqual(result.code, 1, result.output)
        assert.match(result.output, /^stale: packages\/sdk\/src\/generated\/operations\.ts$/mu)
        assert.include(result.output, 'node --run regen')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )
})
