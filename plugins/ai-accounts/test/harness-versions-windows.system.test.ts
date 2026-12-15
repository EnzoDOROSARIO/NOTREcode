import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { harnessVersions } from '../src/version-contract.ts'
import { accountsKernel, withEnv } from './harness.ts'

/**
 * The harness inventory on Windows, apart from `harness-versions.system.test.ts`, whose fixtures are `#!/bin/sh` scripts
 * Windows cannot start: this file runs in CI's Windows job.
 */
describe.runIf(globalThis.process.platform === 'win32')('harness versions on Windows', () => {
  // Windows names a CLI by each PATHEXT extension in every PATH directory: on a long PATH the candidate list ran past its
  // cap before reaching `C:\Users\me\.local\bin\claude.exe`, which then read as missing.
  it.live('finds a CLI late on a long PATH with the full PATHEXT', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-versions-' })
        const early = Array.from({ length: 80 }, (_, index) => path.join(root, `empty-${String(index)}`))
        yield* Effect.forEach(early, directory => fs.makeDirectory(directory), { discard: true })
        const late = path.join(root, 'late')
        yield* fs.makeDirectory(late)
        // A real program that is not Claude Code: its `--version` fails, but the file is found, so the row is not `missing`.
        yield* fs.copyFile(path.join(globalThis.process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'whoami.exe'), path.join(late, 'claude.exe'))
        const { kernel } = yield* accountsKernel({ accounts: { cli: {} } })
        const rows = yield* kernel
          .invoke(harnessVersions, {})
          .pipe(withEnv({ HOME: root, PATH: [...early, late].join(';'), PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC', TMPDIR: root }))
        const claude = rows.find(each => each.provider === 'claude')
        assert.notStrictEqual(claude?.installedState, 'missing')
        assert.strictEqual(claude?.resolvedPath, path.join(late, 'claude.exe'))
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
