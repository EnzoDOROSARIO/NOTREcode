import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fsApplyPatch } from '../src/contracts.ts'
import { workspace } from './harness.ts'

const patch = (...lines: ReadonlyArray<string>) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')

const source = ['import { a } from "a"', '', 'export const one = () => {', '  return 1', '}', '', 'export const two = () => {', '  return 1', '}', ''].join(
  '\n',
)

describe('fs.applyPatch', () => {
  it.live('adds, updates (with @@ context to pick the right block), moves and deletes in one patch', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({ files: { 'src/lib.ts': source, 'old/name.txt': 'keep\nme\n', 'gone.txt': 'bye\n' } })
      const result = yield* kernel.invoke(fsApplyPatch, {
        allowDelete: true,
        patch: patch(
          '*** Add File: src/new.ts',
          '+export const added = true',
          '*** Update File: src/lib.ts',
          '@@ export const two = () => {',
          '-  return 1',
          '+  return 2',
          '*** Update File: old/name.txt',
          '*** Move to: new/name.txt',
          '@@',
          ' keep',
          '-me',
          '+moved',
          '*** Delete File: gone.txt',
        ),
      })
      assert.deepStrictEqual(result.changes, [
        { path: 'src/new.ts', action: 'add', movedTo: null },
        { path: 'src/lib.ts', action: 'update', movedTo: null },
        { path: 'old/name.txt', action: 'update', movedTo: 'new/name.txt' },
        { path: 'gone.txt', action: 'delete', movedTo: null },
      ])
      const read = (file: string) => fs.readFileString(path.join(root, file))
      assert.strictEqual(yield* read('src/new.ts'), 'export const added = true\n')
      assert.strictEqual(yield* read('src/lib.ts'), source.replace('two = () => {\n  return 1', 'two = () => {\n  return 2'))
      assert.strictEqual(yield* read('new/name.txt'), 'keep\nmoved\n')
      assert.isFalse(yield* fs.exists(path.join(root, 'old/name.txt')))
      assert.isFalse(yield* fs.exists(path.join(root, 'gone.txt')))
    }),
  )

  it.live('context lines match despite trailing whitespace drift; a heredoc wrapper and a missing first @@ are accepted', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({ files: { 'a.txt': 'alpha   \nbeta\ngamma\n' } })
      yield* kernel.invoke(fsApplyPatch, {
        patch: ["<<'EOF'", patch('*** Update File: a.txt', ' alpha', '-beta', '+BETA'), 'EOF'].join('\n'),
      })
      assert.strictEqual(yield* fs.readFileString(path.join(root, 'a.txt')), 'alpha   \nBETA\ngamma\n')
    }),
  )

  it.live('checks the whole patch before writing: a failing hunk leaves earlier hunks unapplied', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({ files: { 'a.txt': 'one\n' } })
      const error = yield* Effect.flip(
        kernel.invoke(fsApplyPatch, { patch: patch('*** Add File: b.txt', '+b', '*** Update File: a.txt', '@@', '-two', '+three') }),
      )
      assert.isTrue(error._tag === 'PatchFailed' && error.path === 'a.txt' && error.hint.includes('fs.read'))
      assert.isFalse(yield* fs.exists(path.join(root, 'b.txt')))
    }),
  )

  it.live('refuses deletes without allowDelete, adds over existing files, escapes and bad syntax, each with a hint', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ files: { 'a.txt': 'one\n' } })
      const apply = (text: string) => Effect.flip(kernel.invoke(fsApplyPatch, { patch: text }))
      const deletion = yield* apply(patch('*** Delete File: a.txt'))
      assert.isTrue(deletion._tag === 'PatchFailed' && deletion.hint.includes('allowDelete'))
      const exists = yield* apply(patch('*** Add File: a.txt', '+x'))
      assert.isTrue(exists._tag === 'FileExists' && exists.hint.includes('Update File'))
      assert.strictEqual((yield* apply(patch('*** Add File: ../x.txt', '+x')))._tag, 'PathOutsideWorkspace')
      const missing = yield* apply(patch('*** Update File: nope.txt', '@@', '-a', '+b'))
      assert.strictEqual(missing._tag, 'FileNotFound')
      const syntax = yield* apply('*** Update File: a.txt\n-one\n+two')
      assert.isTrue(syntax._tag === 'PatchFailed' && syntax.hint.includes('Begin Patch'))
      const badLine = yield* apply(patch('*** Update File: a.txt', '@@', 'one'))
      assert.isTrue(badLine._tag === 'PatchFailed' && badLine.message.includes('start with'))
    }),
  )
})
