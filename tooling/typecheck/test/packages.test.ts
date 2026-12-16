import { assert, describe, it } from '@effect/vitest'
import { type IncludeDirectory, type PackageScope } from '../affected.ts'
import { resolvePackageTokens } from '../packages.ts'

const packages: ReadonlyArray<PackageScope> = [
  { name: '@notrecode/kernel', directory: 'packages/kernel', dependencies: [] },
  { name: '@notrecode/plugin-a', directory: 'plugins/a', dependencies: ['@notrecode/kernel'] },
  { name: '@notrecode/plugin-a-test', directory: 'plugins/a/test', dependencies: ['@notrecode/plugin-a'] },
  { name: '@notrecode/docs', directory: 'docs', dependencies: [] },
]

const include: ReadonlyArray<IncludeDirectory> = [
  { entry: 'packages/*/src', directory: 'packages/kernel/src' },
  { entry: 'plugins/*/src', directory: 'plugins/a/src' },
  { entry: 'plugins/*/test', directory: 'plugins/a/test' },
  { entry: 'docs/src', directory: 'docs/src' },
]

const resolve = (tokens: ReadonlyArray<string>) => resolvePackageTokens({ tokens, packages, include })

describe('per-package selectors', () => {
  it('resolves a full package name, a short name and a directory to that package only', () => {
    for (const token of ['@notrecode/plugin-a', 'plugin-a', 'plugins/a']) {
      const answer = resolve([token])
      assert.strictEqual(answer._tag, 'Selected', token)
      if (answer._tag !== 'Selected') continue
      assert.deepStrictEqual(
        answer.selection.packages.map(pkg => pkg.name),
        ['@notrecode/plugin-a'],
      )
      assert.deepStrictEqual(answer.selection.include, ['plugins/a/src'])
    }
  })

  it('keeps a nested test package out of its parent package scope and selects it by its own directory', () => {
    const parent = resolve(['plugins/a'])
    assert.strictEqual(parent._tag, 'Selected')
    if (parent._tag === 'Selected') assert.notInclude(parent.selection.include, 'plugins/a/test')
    const test = resolve(['plugins/a/test'])
    assert.strictEqual(test._tag, 'Selected')
    if (test._tag === 'Selected') {
      assert.deepStrictEqual(
        test.selection.packages.map(pkg => pkg.name),
        ['@notrecode/plugin-a-test'],
      )
      assert.deepStrictEqual(test.selection.include, ['plugins/a/test'])
    }
  })

  it('resolves a path inside a package directory to that package and unions several tokens', () => {
    const inside = resolve(['plugins/a/src/index.ts'])
    assert.strictEqual(inside._tag, 'Selected')
    if (inside._tag === 'Selected')
      assert.deepStrictEqual(
        inside.selection.packages.map(pkg => pkg.name),
        ['@notrecode/plugin-a'],
      )
    const both = resolve(['docs', '@notrecode/kernel'])
    assert.strictEqual(both._tag, 'Selected')
    if (both._tag === 'Selected') {
      assert.deepStrictEqual(
        both.selection.packages.map(pkg => pkg.name),
        ['@notrecode/docs', '@notrecode/kernel'],
      )
      assert.deepStrictEqual(both.selection.include, ['docs/src', 'packages/kernel/src'])
    }
  })

  it('refuses an ambiguous directory, an unknown token and a package that owns no include directory', () => {
    const ambiguous = resolve(['plugins'])
    assert.strictEqual(ambiguous._tag, 'Invalid')
    if (ambiguous._tag === 'Invalid') assert.include(ambiguous.message, 'matches 2 workspace packages')
    const unknown = resolve(['plugins/nope'])
    assert.strictEqual(unknown._tag, 'Invalid')
    if (unknown._tag === 'Invalid') assert.include(unknown.message, 'unknown package plugins/nope')
    const noInclude = resolvePackageTokens({
      tokens: ['@notrecode/empty'],
      packages: [...packages, { name: '@notrecode/empty', directory: 'packages/empty', dependencies: [] }],
      include,
    })
    assert.strictEqual(noInclude._tag, 'Invalid')
    if (noInclude._tag === 'Invalid') assert.include(noInclude.message, 'owns no tsconfig include directory')
  })
})
