import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { nameVerdict } from '../name-verdict.ts'
import { oldProductName } from '../rules/old-product-name.ts'
import { TreeRules } from '../tree.ts'

// Spelled in parts so this file is not a hit of its own.
const product = 'ma' + 'ocode'
const command = 'ma' + 'o'

const allowFile = 'tooling/tree-rules/old-product-name.allow.json'

describe('the old product name', () => {
  it('is the product in any case, and the command only as a lower-case word', () => {
    const linesOf = (text: string) => oldProductName.scan({ path: 'a.md', text })
    assert.deepStrictEqual(linesOf(`one\n  run ${command} serve\n${product.toUpperCase()}_HOME`), [
      `2: run ${command} serve`,
      `3: ${product.toUpperCase()}_HOME`,
    ])
    assert.isUndefined(linesOf(`${command.toUpperCase()}=1 ${command}ri`))
  })

  it.effect('is refused in every file the repository holds, dot directories included, and never in ignored output', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-old-name-' })
      const write = Effect.fn('write')(function* (file: string, text: string) {
        yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
        yield* fs.writeFileString(path.join(root, file), text)
      })
      const held = ['README.md', '.new-tool/config.yml', 'plans/rename.md', 'plans/done.md']
      yield* Effect.forEach([...held, 'docs/generated.md', '.git-ignored/a.md', '.tmp/notes.md'], file => write(file, product))
      yield* write('plans/done.md', 'NOTREcode')
      yield* write(allowFile, JSON.stringify({ externalNames: [], aboutTheRename: ['plans/rename.md', 'plans/done.md'], recordings: [] }))
      // A snapshot on a fleet worker: no VCS, and the list its coordinator took.
      yield* write('.notrecode/test-remote-files', held.join('\0'))
      const tree = yield* TreeRules.read(root, [oldProductName])
      const reds = yield* nameVerdict.judge({ root, tree })

      assert.deepStrictEqual(tree.files, [
        '.git-ignored/a.md',
        '.new-tool/config.yml',
        'README.md',
        'docs/generated.md',
        'plans/done.md',
        'plans/rename.md',
        allowFile,
      ])
      assert.deepStrictEqual(
        reds.map(({ file }) => file),
        [allowFile, '.new-tool/config.yml', 'README.md'],
      )
      assert.include(reds[0]?.message, 'plans/done.md')
      assert.include(reds[1]?.message, `.new-tool/config.yml:1: ${product}`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
