import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fsMentions } from '../src/contracts.ts'
import { workspace } from './harness.ts'

const files = {
  '.gitignore': 'dist/\n*.log\n',
  'src/index.ts': 'export const answer = 42\n',
  'src/composer/mentions.ts': 'export const token = 1\n',
  'src/composer/menu.tsx': 'export const menu = 1\n',
  'src/deep/answer.tsx': 'const Answer = 1\n',
  'docs/mentions.md': '# mentions\n',
  'dist/mentions.js': 'ignored\n',
  'debug.log': 'ignored\n',
  'node_modules/pkg/mentions.js': 'ignored\n',
}

describe('fs.mentions', () => {
  it.live('ranks the workspace paths a composer `@` completes, best match first', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ files })
      const typed = yield* kernel.invoke(fsMentions, { query: 'composer/men' })
      // Two names match equally well: the shorter path wins.
      assert.deepStrictEqual(typed.paths, ['src/composer/menu.tsx', 'src/composer/mentions.ts'])
      // A contiguous path segment outranks a scattered subsequence.
      const names = yield* kernel.invoke(fsMentions, { query: 'mentions' })
      assert.deepStrictEqual(names.paths, ['docs/mentions.md', 'src/composer/mentions.ts'])
    }),
  )

  it.live('stays case-insensitive, matches a subsequence, and never lists an ignored path', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ files })
      assert.deepInclude((yield* kernel.invoke(fsMentions, { query: 'INDEX' })).paths, 'src/index.ts')
      const loose = yield* kernel.invoke(fsMentions, { query: 'srcdpans' })
      assert.deepInclude(loose.paths, 'src/deep/answer.tsx')
      const every = yield* kernel.invoke(fsMentions, { query: '', limit: 100 })
      for (const ignored of ['dist/mentions.js', 'debug.log', 'node_modules/pkg/mentions.js']) assert.notInclude(every.paths, ignored)
      assert.include(every.paths, 'src/index.ts')
    }),
  )

  it.live('caps the list and says how much it left out', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ files })
      assert.deepInclude(yield* kernel.invoke(fsMentions, { query: 'src', limit: 1 }), { total: 4, truncated: true })
      assert.strictEqual((yield* kernel.invoke(fsMentions, { query: 'composer', limit: 1 })).paths.length, 1)
      // A query nothing matches is an empty list, not an error: the composer shows "no file matches".
      assert.deepStrictEqual((yield* kernel.invoke(fsMentions, { query: 'zzzznomatch' })).paths, [])
    }),
  )
})
