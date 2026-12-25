import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { scratch } from '@notrecode/cli-testing/scratch'
import { parityRecorder } from './parity.ts'

/**
 * The recorded outputs that move when any built-in plugin adds, removes or rewords what it declares: a setting, its
 * default or its description, or a guard of an operation. No import tells such a change from any other edit of a plugin,
 * so five of them reached main with a stale recording in December 2026. This file is a tree guard: every landing runs
 * it, so it holds these four cases and nothing else. The other B1 commands are in `remote-b1.test.ts`.
 *
 * Retake one that was meant to move with `NOTRECODE_RENDER_BASELINE=<name>`.
 */
const cases: ReadonlyArray<{ readonly name: string; readonly args: ReadonlyArray<string> }> = [
  // Scoped to one built-in: an unscoped `config get` or `config schema` prints every setting the installation has, so its
  // baseline moved whenever a built-in, a built-in setting or a runtime setting was added. These two prove the format of
  // a listing (marker, value, source, default, scopes), and the full-set assertion lives in `remote-plugins.test.ts`.
  { name: 'b1-config-get', args: ['config', 'get', '--plugin', 'threads'] },
  { name: 'b1-config-schema', args: ['config', 'schema', '--plugin', 'runs'] },
  { name: 'b1-config-search', args: ['config', 'search', 'port'] },
  { name: 'b1-ops-explain-guarded', args: ['ops', 'explain', 'processes.start'] },
]

/** The home the recordings were made in: a modified setting prints its row with `*`, and the URL sets the column's width. */
const config = {
  plugins: { builtin: { federation: { enabled: true, config: { publicUrl: 'http://127.0.0.1:7340' } }, threads: { config: { autoArchive: false } } } },
}

describe('what the built-in plugins declare prints as recorded', () => {
  it.live('the settings listings, the settings search and the guards of an operation', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dirs = yield* scratch
      yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify(config, null, 2))
      const parity = yield* parityRecorder(dirs)
      for (const each of cases) yield* parity.check(each.name, each.args)
      assert.deepStrictEqual(parity.mismatches, [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
  )
})
