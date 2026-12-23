import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Selection } from '@notrecode/project-checks/contracts'
import { ChangedFiles } from '../changed.ts'

/** The unit files `--changed` and the preflight run for a given answer of the selector: in-process, no Vitest and no VCS. */
const guard = 'apps/cli/test/contract.test.ts'
const near = 'plugins/a/test/near.test.ts'
const importer = 'apps/web/test/importer.test.ts'
const far = Array.from({ length: 700 }, (_, index) => `plugins/z/test/far-${String(index)}.test.ts`)
const universe = [guard, near, importer, ...far]

const filesFor = (input: { readonly selection: Selection; readonly changed: ReadonlyArray<string>; readonly over?: 'refuse' | 'cut' }) =>
  ChangedFiles.filesFor({
    selection: input.selection,
    changed: input.changed,
    universe: Effect.succeed([...universe, ...input.changed.filter(file => file.endsWith('.test.ts') && !universe.includes(file))]),
    durations: {},
    text: file => Effect.succeed(file === importer ? "import { thing } from '../../../plugins/a/src/thing.ts'" : ''),
    over: input.over ?? 'refuse',
  })

const selected = (files: ReadonlyArray<string>, unrecorded: ReadonlyArray<string> = []): Selection => ({
  _tag: 'Selected',
  files,
  recorded: files.length - unrecorded.length,
  unrecorded,
})

describe('the unit files a change needs', () => {
  it.effect('are exactly the selected ones when the record can answer', () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* filesFor({ selection: selected([near, far[0] ?? '']), changed: ['plugins/a/src/thing.ts'] }), {
        files: [near, far[0] ?? ''],
        left: undefined,
      })
    }),
  )

  it.effect('are the guards and the nearest tests when it cannot, a new test file always, and the rest is counted', () =>
    Effect.gen(function* () {
      const added = 'plugins/new/test/added.test.ts'
      const answer = yield* filesFor({
        selection: { _tag: 'Full', reason: 'added', paths: ['plugins/a/src/thing.ts'] },
        changed: ['plugins/a/src/thing.ts', added],
      })
      assert.deepEqual(answer.files, [guard, importer, near, added].sort())
      assert.include(answer.left ?? '', '4 unit files in this run, 700 left')
      assert.include(answer.left ?? '', 'plugins/a/src/thing.ts is new')
    }),
  )

  it.effect('are the same when the record knows only a few files, plus those it connects to the change', () =>
    Effect.gen(function* () {
      const connected = far[3] ?? ''
      const answer = yield* filesFor({
        selection: selected(
          universe,
          universe.filter(file => file !== connected),
        ),
        changed: ['plugins/a/src/thing.ts'],
      })
      assert.deepEqual(answer.files, [guard, importer, near, connected].sort())
      assert.include(answer.left ?? '', '699 left')
      assert.include(answer.left ?? '', 'no record of 702 unit files')
    }),
  )

  it.effect('past the ceiling are refused with what to run, and cut for the preflight', () =>
    Effect.gen(function* () {
      const asked = { selection: selected(universe), changed: ['plugins/a/src/thing.ts'] }
      const refused = yield* Effect.flip(filesFor(asked))
      assert.include(refused.message, '703 unit files')
      assert.include(refused.hint, 'test:remote -- unit <test files>')
      const answer = yield* filesFor({ ...asked, over: 'cut' })
      assert.isBelow(answer.files.length, ChangedFiles.mostFiles)
      assert.includeMembers([...answer.files], [guard, near, importer])
      assert.include(answer.left ?? '', `${String(703 - answer.files.length)} left`)
    }),
  )
})
