import { assert, describe, it } from '@effect/vitest'
import { parseDocument } from '../src/frontmatter.ts'
import { Glob } from '../src/glob.ts'
import { extractImports } from '../src/imports.ts'

describe('compileGlob', () => {
  it('follows gitignore-style anchoring', () => {
    const cases: ReadonlyArray<readonly [string, string, boolean]> = [
      ['*.md', 'README.md', true],
      ['*.md', 'docs/deep/guide.md', true],
      ['/*.md', 'docs/guide.md', false],
      ['/*.md', 'guide.md', true],
      ['src/**/*.{ts,tsx}', 'src/a/b/view.tsx', true],
      ['src/**/*.{ts,tsx}', 'src/view.ts', true],
      ['src/**/*.{ts,tsx}', 'lib/view.ts', false],
      ['src/*.ts', 'src/a/view.ts', false],
      ['file[0-9].txt', 'file7.txt', true],
      ['photos [2024/**', 'photos [2024/a.png', false],
      ['docs/**', 'docs/a/b.md', true],
    ]
    for (const [pattern, path, expected] of cases) assert.strictEqual(Glob.compile(pattern)(path), expected, `${pattern} vs ${path}`)
  })
})

describe('extractImports', () => {
  it('reads escaped spaces and ignores code, emails and scoped package names', () => {
    assert.deepStrictEqual(extractImports('see @Design\\ Docs/api.md, @README and `@not` or a@b.c\n~~~\n@fenced\n~~~\n@@twice'), [
      'Design Docs/api.md',
      'README',
    ])
  })
})

describe('parseDocument', () => {
  it('strips frontmatter and loads unfiltered when it does not decode', () => {
    const parsed = parseDocument('---\napplyTo: true\n---\nbody')
    assert.strictEqual(parsed.body, 'body')
    assert.deepStrictEqual(parsed.frontmatter.applyTo, [])
    assert.isDefined(parsed.frontmatterProblem)
    assert.deepStrictEqual(parseDocument('---\napplyTo: [a/**, "b/*.ts"]\n---\nx').frontmatter.applyTo, ['a/**', 'b/*.ts'])
    assert.strictEqual(parseDocument('no header').body, 'no header')
  })
})
