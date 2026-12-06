import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { PlanTruth } from '../plan-truth.ts'

const plan = [
  '| Slice | What | Fails first | State |',
  '| ----- | ---- | ----------- | ----- |',
  '| A1 | Export themes through `themes.export` | `tooling/fixture/test/themes.test.ts` | open |',
  '| A2 | Restyle `apps/web/src/web/theme.ts` | — | ○ |',
  '| A3 | Diff profiles through `profiles.diff` | `tooling/fixture/test/missing.test.ts` | not started |',
  '| A4 | Already done with `themes.export` | `tooling/fixture/test/themes.test.ts` | landed |',
].join('\n')

const vision = ['Status: ✓ done · ○ not built', '7. ○ Themes travel between installs through `themes.export`.', '8. ✓ Done with `themes.export`.'].join('\n')

const generated = ['export const exposedOperationIds: ReadonlyArray<string> = [', '  "themes.export",', '  "themes.list",', ']'].join('\n')

describe('plan-truth: not-started rows that name what main already has', () => {
  it('reads open rows from tables and VISION lines, and ignores rows that say anything else', () => {
    const rows = PlanTruth.openRows({ file: 'plans/work/x.md', text: plan })
    assert.deepStrictEqual(
      rows.map(row => [row.label, row.line]),
      [
        ['A1', 3],
        ['A2', 4],
        ['A3', 5],
      ],
    )
    const visionRows = PlanTruth.openRows({ file: 'VISION.md', text: vision })
    assert.deepStrictEqual(
      visionRows.map(row => [row.label, row.names]),
      [['7', ['themes.export']]],
    )
  })

  it('flags an existing test file and a listed operation, never a file the row only modifies or a name main lacks', () => {
    const rows = PlanTruth.openRows({ file: 'plans/work/x.md', text: plan })
    const suspects = PlanTruth.suspectsOf({
      rows,
      fileExists: name => name === 'tooling/fixture/test/themes.test.ts' || name === 'apps/web/src/web/theme.ts',
      operations: PlanTruth.operationsOf(generated),
    })
    assert.deepStrictEqual(
      suspects.map(suspect => [suspect.row.label, suspect.kind, suspect.name]),
      [
        ['A1', 'operation', 'themes.export'],
        ['A1', 'test file', 'tooling/fixture/test/themes.test.ts'],
      ],
    )
    assert.include(PlanTruth.render(suspects[0]!), 'plans/work/x.md:3 A1')
  })

  it('flags a decision id used twice in one plan, never a slice table that repeats the ids it implements', () => {
    const text = [
      '| #   | Decision | Status |',
      '| --- | -------- | ------ |',
      '| D38 | Replay mode | `DECIDED` |',
      '| D39 | Playhead | `DECIDED` |',
      '',
      '| Slice | Implements |',
      '| ----- | ---------- |',
      '| D38   | the scrubber |',
      '',
      '| #   | Question | Decision |',
      '| --- | -------- | -------- |',
      '| D38 | Comments | Messages only |',
    ].join('\n')
    assert.deepStrictEqual(PlanTruth.duplicateIds({ file: 'plans/work/m.md', text }), [{ file: 'plans/work/m.md', id: 'D38', lines: [3, 12] }])
  })

  it.effect('checks a checkout: plans, plans/work and VISION.md against its files and its SDK table', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'plan-truth-' })
        for (const dir of ['plans/work', 'tooling/fixture/test', 'packages/sdk/src/generated'])
          yield* fs.makeDirectory(path.join(root, dir), { recursive: true })
        yield* fs.writeFileString(path.join(root, 'plans/work/x.md'), plan)
        yield* fs.writeFileString(path.join(root, 'VISION.md'), vision)
        yield* fs.writeFileString(path.join(root, 'tooling/fixture/test/themes.test.ts'), '')
        yield* fs.writeFileString(path.join(root, 'packages/sdk/src/generated/operations.ts'), generated)
        const { suspects } = yield* PlanTruth.check(root)
        assert.deepStrictEqual(
          suspects.map(suspect => `${suspect.row.file}:${suspect.row.line} ${suspect.name}`),
          ['VISION.md:2 themes.export', 'plans/work/x.md:3 themes.export', 'plans/work/x.md:3 tooling/fixture/test/themes.test.ts'],
        )
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
