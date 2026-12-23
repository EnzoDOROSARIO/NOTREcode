import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { findOnPath, run } from '@notrecode/secret-stores'
import { Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { NoVaults } from '../../../tooling/vitest/no-vaults.ts'
import { vaults } from '../src/vaults.ts'

/** Every program the vault rows start, for a read or for the readiness check. */
const binaries = [...new Set(vaults.flatMap(vault => [vault.binary, vault.ready.binary]))]

// `NOTRECODE_PASS_LIVE=1` is a person asking for the real `pass`: that run has no stand-ins, on purpose.
describe.skipIf(globalThis.process.env['NOTRECODE_PASS_LIVE'] === '1')("the machine's own password managers", () => {
  it.effect('are out of reach of a test: every vault CLI on PATH is a stand-in that refuses', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const searchPath = globalThis.process.env['PATH'] ?? ''
      const found = yield* Effect.forEach(binaries, binary =>
        findOnPath({ fs, path }, { binary, searchPath }).pipe(Effect.map(at => [binary, Option.getOrElse(at, () => 'not on PATH')] as const)),
      )
      // Compared before anything is started: on a red run the program found here is the owner's real one.
      assert.deepStrictEqual(
        found,
        binaries.map(binary => [binary, path.join(NoVaults.folder, binary)] as const),
      )
      const answers = yield* Effect.forEach(
        found,
        ([binary, at]) => run(spawner, at, { backend: binary, args: ['--version'], next: '' }).pipe(Effect.map(answer => ({ binary, ...answer }))),
        { concurrency: 'unbounded' },
      )
      for (const answer of answers) {
        assert.strictEqual(answer.exitCode, 1, answer.binary)
        assert.strictEqual(answer.stdout, '', answer.binary)
        assert.include(answer.stderr, `${answer.binary}: a test may not use the password manager of this machine`)
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('stay out of reach of a vitest a test starts, and answer only a run that asks for them by name', () => {
    const { folder, pathFor } = NoVaults
    assert.strictEqual(pathFor({ PATH: '/usr/bin' }), `${folder}:/usr/bin`)
    assert.strictEqual(pathFor({ PATH: `${folder}:/usr/bin` }), `${folder}:/usr/bin`)
    assert.strictEqual(pathFor({ PATH: `/fake:${folder}:/usr/bin` }), `${folder}:/fake:${folder}:/usr/bin`)
    assert.strictEqual(pathFor({}), folder)
    assert.strictEqual(pathFor({ PATH: '/usr/bin', NOTRECODE_PASS_LIVE: '1' }), '/usr/bin')
  })
})
