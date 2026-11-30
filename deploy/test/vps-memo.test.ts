import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { hashDirectory } from 'alchemy/Command/Memo'
import { Effect, FileSystem, Path } from 'effect'
import { vpsMemo } from '../src/vps-memo.ts'

it.layer(NodeServices.layer)(it => {
  it.effect('a sibling package edit and the root lockfile change the VPS memo hash', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      for (const [file, content] of [
        ['.git/HEAD', 'ref: x'],
        ['pnpm-lock.yaml', 'a'],
        ['deploy/package.json', '{}'],
        ['deploy/src/vps.ts', '1'],
        ['packages/kernel/src/a.ts', '1'],
        ['plugins/threads/src/b.ts', '1'],
        ['docs/notes.md', '1'],
      ] as const) {
        const target = path.join(root, file)
        yield* fs.makeDirectory(path.dirname(target), { recursive: true })
        yield* fs.writeFileString(target, content)
      }
      const hash = () => hashDirectory({ cwd: path.join(root, 'deploy'), memo: vpsMemo })
      const before = yield* hash()
      yield* fs.writeFileString(path.join(root, 'packages/kernel/src/a.ts'), '2')
      const after = yield* hash()
      assert.notStrictEqual(after, before)
      yield* fs.writeFileString(path.join(root, 'pnpm-lock.yaml'), 'b')
      assert.notStrictEqual(yield* hash(), after)
    }),
  )
  it.effect('a file outside the include set leaves the hash unchanged', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, '.git'), { recursive: true })
      yield* fs.makeDirectory(path.join(root, 'deploy/src'), { recursive: true })
      yield* fs.makeDirectory(path.join(root, 'docs'), { recursive: true })
      yield* fs.writeFileString(path.join(root, '.git/HEAD'), 'ref: x')
      yield* fs.writeFileString(path.join(root, 'deploy/src/vps.ts'), '1')
      yield* fs.writeFileString(path.join(root, 'docs/notes.md'), '1')
      const hash = () => hashDirectory({ cwd: path.join(root, 'deploy'), memo: vpsMemo })
      const before = yield* hash()
      yield* fs.writeFileString(path.join(root, 'docs/notes.md'), '2')
      assert.strictEqual(yield* hash(), before)
    }),
  )
})
