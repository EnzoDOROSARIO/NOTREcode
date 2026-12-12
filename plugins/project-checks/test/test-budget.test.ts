import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { expect } from 'vitest'
import { budgeted } from '../src/test-budget.ts'

/**
 * A landing's unit run under a budget: the files closest to the change run, the rest is deferred to main's full run, and
 * no file over the per-file cap runs in a gate. In-process: the selection, the recorded times and the sources are given.
 */

const seconds = new Map([
  ['plugins/a/test/a.test.ts', 2],
  ['apps/cli/test/contract.test.ts', 11],
  ['plugins/a/test/b.test.ts', 5],
  ['apps/web/test/imports-thing.test.ts', 4],
  ['apps/web/test/far.test.ts', 6],
  ['docs/test/catalog-projection.test.ts', 296],
])

const sources = new Map([
  ['apps/web/test/imports-thing.test.ts', `import { thing } from '../../../plugins/a/src/thing.ts'\n`],
  ['apps/web/test/far.test.ts', `import { boot } from '@notrecode/runtime'\n`],
])

const selection = {
  _tag: 'Selected' as const,
  files: [...seconds.keys()].sort(),
  recorded: seconds.size,
  unrecorded: [],
  added: ['tree-guards' as const],
}

const cut = (input: { readonly budgetSeconds: number; readonly changed?: ReadonlyArray<string>; readonly fileOverheadSeconds?: number }) =>
  budgeted({
    selection,
    changed: input.changed ?? ['plugins/a/src/thing.ts', 'plugins/a/test/a.test.ts'],
    durations: { seconds, unknownSeconds: 3 },
    budgetSeconds: input.budgetSeconds,
    maxFileSeconds: 90,
    fileOverheadSeconds: input.fileOverheadSeconds ?? 0,
    text: file => Effect.succeed(sources.get(file) ?? ''),
  })

describe('a budgeted landing run', () => {
  it.effect('runs the touched test, the tree guards, the package and the direct importers before the rest, until the budget is spent', () =>
    Effect.gen(function* () {
      const answer = yield* cut({ budgetSeconds: 10 })
      expect(answer.files).toEqual([
        'apps/cli/test/contract.test.ts',
        'apps/web/test/imports-thing.test.ts',
        'plugins/a/test/a.test.ts',
        'plugins/a/test/b.test.ts',
      ])
      expect(answer.deferred).toEqual({
        files: ['apps/web/test/far.test.ts', 'docs/test/catalog-projection.test.ts'],
        seconds: 302,
        slow: ['docs/test/catalog-projection.test.ts'],
        budgetSeconds: 10,
      })
    }),
  )

  it.effect('never runs a file over the per-file cap, also when the change touched it, and names it', () =>
    Effect.gen(function* () {
      const answer = yield* cut({ budgetSeconds: 10_000, changed: ['docs/test/catalog-projection.test.ts'] })
      expect(answer.files).not.toContain('docs/test/catalog-projection.test.ts')
      expect(answer.deferred?.slow).toEqual(['docs/test/catalog-projection.test.ts'])
      expect(answer.deferred?.files).toEqual(['docs/test/catalog-projection.test.ts'])
    }),
  )

  it.effect('charges every budgeted file its overhead beyond the recorded time, so many tiny files cannot fill a gate', () =>
    Effect.gen(function* () {
      // b (5 s) fits 10 recorded seconds alone, but not with 6 s of import and setup on top of it.
      const answer = yield* cut({ budgetSeconds: 10, fileOverheadSeconds: 6 })
      expect(answer.files).toEqual(['apps/cli/test/contract.test.ts', 'apps/web/test/imports-thing.test.ts', 'plugins/a/test/a.test.ts'])
      expect(answer.deferred?.files).toEqual(['apps/web/test/far.test.ts', 'docs/test/catalog-projection.test.ts', 'plugins/a/test/b.test.ts'])
      expect(answer.deferred?.seconds).toBe(307)
    }),
  )

  it.effect('drops no file: every selected file either runs or is deferred, never both', () =>
    Effect.gen(function* () {
      for (const budgetSeconds of [0, 5, 10, 20, 10_000]) {
        const answer = yield* cut({ budgetSeconds })
        const deferred = answer.deferred?.files ?? []
        expect([...answer.files, ...deferred].sort()).toEqual(selection.files)
        expect(answer.files.filter(file => deferred.includes(file))).toEqual([])
        expect(answer.recorded).toBe(answer.files.length)
      }
    }),
  )
})
