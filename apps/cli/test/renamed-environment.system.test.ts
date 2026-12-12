import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runChild } from '@notrecode/kernel-test/child'
import { Effect, FileSystem, Path } from 'effect'

const root = new URL('../../../', import.meta.url)

/**
 * `MAOCODE_HOME` is what the product was called before NOTREcode; the code reads only `NOTRECODE_HOME` now. A shell, a
 * systemd unit or a CI job still exporting the old name therefore boots `notre` on the *default* home while whoever runs it
 * believes it acts on another installation (2026-12-12: a fleet server booted on an empty `$HOME/.notrecode` that way, and
 * the empty home it created hid the data it was meant to serve).
 *
 * So the entry refuses, in one sentence, before it creates anything: no compile cache, no migrated home, no database. Both
 * names set is a working setup (the new one wins), and neither is the default home as it always was. A run's own observable
 * is its compile cache directory, which lands under the home it resolved (`apps/cli/test/compile-cache.system.test.ts`), so
 * a `--help` proves which home the process used without booting a runtime.
 */
describe('an environment that still names the old home', () => {
  it.live(
    'refuses an old-only name before any storage exists, lets NOTRECODE_HOME win, and keeps the default home',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* path.fromFileUrl(root)
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-renamed-environment-' })
          const main = path.join(project, 'apps/cli/src/main.ts')
          const work = path.join(scratch, 'project')
          yield* fs.makeDirectory(work)

          // Runs `main.ts` as `notre` does, with the two variables Node reads before any JavaScript runs dropped, because a
          // runner's own `NODE_COMPILE_CACHE` would move the directory this test reads as proof.
          const wrapper = path.join(scratch, 'run.mjs')
          yield* fs.writeFileString(
            wrapper,
            [
              'delete process.env.NODE_COMPILE_CACHE',
              'delete process.env.NODE_DISABLE_COMPILE_CACHE',
              'process.argv.splice(1, 1)',
              'await import(process.argv[1])',
              '',
            ].join('\n'),
          )
          const run = (env: Record<string, string>) =>
            runChild({ command: 'node', args: [wrapper, main, '--help'], cwd: work, env: { NOTRECODE_SHARED_SERVER: 'off', ...env } })

          // 1. The old name only: the one sentence, a failure exit, and nothing created on any guessed home.
          const userHome = path.join(scratch, 'user')
          yield* fs.makeDirectory(userHome)
          const legacyHome = path.join(scratch, 'legacy-home')
          const refused = yield* run({ HOME: userHome, MAOCODE_HOME: legacyHome, NOTRECODE_HOME: '' })
          assert.strictEqual(refused.exitCode, 1, `a stale MAOCODE_HOME did not fail the run:\n${refused.stdout}\n${refused.stderr}`)
          assert.include(
            refused.stderr,
            'MAOCODE_HOME is set but NOTREcode reads NOTRECODE_HOME: set NOTRECODE_HOME=<same path> (or unset MAOCODE_HOME)',
            `the refusal does not name the fix:\n${refused.stderr}`,
          )
          assert.isFalse(yield* fs.exists(legacyHome), `the refused run created the home the old name points at: ${legacyHome}`)
          assert.isFalse(yield* fs.exists(path.join(userHome, '.notrecode')), 'the refused run created the default home, which is the bug it exists to prevent')
          assert.isFalse(yield* fs.exists(path.join(userHome, '.maocode')), 'the refused run started a migration')

          // 2. Both names: the one NOTREcode reads decides, and neither the default home nor the old path is touched. The
          //    boot trace names the compile-cache directory under the home the run resolved, before any chunk loads.
          const newHome = path.join(scratch, 'new-home')
          const both = yield* run({ HOME: userHome, MAOCODE_HOME: legacyHome, NOTRECODE_HOME: newHome, NOTRECODE_BOOT_TRACE: '1' })
          assert.strictEqual(both.exitCode, 0, `both names set was refused:\n${both.stdout}\n${both.stderr}`)
          assert.include(
            both.stderr,
            `compile cache ${path.join(newHome, 'cache', 'node-compile', 'source')}`,
            `both names set: the run did not resolve NOTRECODE_HOME:\n${both.stderr}`,
          )
          assert.notInclude(both.stderr, `compile cache ${path.join(userHome, '.notrecode')}`, 'both names set: the run fell back to the default home')
          assert.isFalse(yield* fs.exists(legacyHome), 'both names set: the run created the home the old name names')

          // 3. Neither: the default `$HOME/.notrecode`, which is what a person without a configured home gets.
          const plainHome = path.join(scratch, 'plain-user')
          yield* fs.makeDirectory(plainHome)
          const plain = yield* run({ HOME: plainHome, NOTRECODE_HOME: '', NOTRECODE_BOOT_TRACE: '1' })
          assert.strictEqual(plain.exitCode, 0, `the default home was refused:\n${plain.stdout}\n${plain.stderr}`)
          assert.include(
            plain.stderr,
            `compile cache ${path.join(plainHome, '.notrecode', 'cache', 'node-compile', 'source')}`,
            `with neither name set, the run did not use $HOME/.notrecode:\n${plain.stderr}`,
          )
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // Four real `notre` starts (three of them loading the CLI) scan the checkout's imports on a cold compile cache.
    180_000,
  )
})
