import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { type Scratch, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** A home profile that declares the accounts a person expects, the shape `~/.maocode/profiles/alex.json` uses. */
const declareInProfile = (dirs: Scratch, accounts: ReadonlyArray<{ provider: string; name: string }>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
    yield* fs.writeFileString(path.join(dirs.home, 'profiles', 'alex.json'), JSON.stringify({ format: 'maocode.profile', version: 1, name: 'alex', accounts }))
    // What `mao profiles use alex` writes: the profile has to be the active one for its declarations to apply.
    yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ profile: { default: 'alex' } }))
  })

describe('accounts a profile declares', () => {
  live(
    '`mao accounts list` shows them under the ids the profile names, in their own CLI profiles',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* declareInProfile(dirs, [
          { provider: 'claude', name: 'claude-work' },
          { provider: 'codex', name: 'codex-alex2' },
        ])
        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['accounts', 'list'] })
        assert.isTrue(listed.success, listed.output)
        assert.include(listed.stdout, 'claude-work')
        assert.include(listed.stdout, 'codex-alex2')
        // A declared account with no login on this machine gets its own profile directory, never a copied credential.
        const path = yield* Path.Path
        const profiles = path.join(dirs.home, 'ai-accounts', 'profiles', 'codex', 'codex-alex2')
        const fs = yield* FileSystem.FileSystem
        assert.isTrue(yield* fs.exists(profiles))
        const info = yield* fs.stat(profiles)
        assert.strictEqual(info.mode & 0o777, 0o700)
      }),
    // Two CLI boots on a fresh home (SQLite, the accounts plugin): 20 s covers a loaded runner.
    20_000,
  )
})
