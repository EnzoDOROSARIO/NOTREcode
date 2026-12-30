import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { BundledCliTests } from '../bundled-cli-tests.ts'

const root = new URL('../../../', import.meta.url)
const { afterPush, bundlerFiles } = BundledCliTests

describe('the bundled CLI tests a change to the bundler owes', () => {
  const tracked = new Set([...afterPush, 'apps/cli/build.ts'])

  it('lists them for a bundler file, without those the gate has and those that are gone', () => {
    const [first = '', second = '', ...others] = afterPush
    assert.deepStrictEqual(BundledCliTests.owed({ changed: ['apps/cli/build.ts'], tracked, gate: new Set() }), afterPush)
    const present = new Set([...tracked].filter(file => file !== second))
    assert.deepStrictEqual(BundledCliTests.owed({ changed: ['tooling/build-externals.ts'], tracked: present, gate: new Set([first]) }), others)
  })

  it('lists none for any other change', () => {
    assert.deepStrictEqual(BundledCliTests.owed({ changed: ['apps/cli/src/main.ts'], tracked, gate: new Set() }), [])
  })

  it.effect('the declared files are the ones in the tree: a new import of the bundler or a new bundle test needs its row', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const read = (file: string) => fs.readFileString(new URL(file, root).pathname)
      const build = yield* read('apps/cli/build.ts')
      const imported = [...build.matchAll(/ from '(\.{1,2}\/[^']+)'/gu)].map(match =>
        new URL(match[1] ?? '', new URL('apps/cli/', root)).pathname.slice(root.pathname.length),
      )
      assert.isAbove(imported.length, 5)
      assert.deepStrictEqual(['apps/cli/build.ts', ...imported.filter(file => !file.endsWith('.gen.ts'))].sort(), [...bundlerFiles].sort())

      const always = /^SYSTEM_ALWAYS="([^"]+)"/mu.exec(yield* read('tooling/land-queue/land-git.sh'))?.[1]?.split(' ') ?? []
      const tests = (yield* fs.readDirectory(new URL('apps/cli/test', root).pathname)).filter(name => /^bundle-.*\.system\.test\.ts$/u.test(name))
      assert.deepStrictEqual([...afterPush, ...always].sort(), tests.map(name => `apps/cli/test/${name}`).sort())
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
