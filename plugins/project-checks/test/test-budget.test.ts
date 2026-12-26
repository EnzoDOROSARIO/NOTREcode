import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { expect } from 'vitest'
import { budgeted, TestShards } from '../src/test-budget.ts'

const { boundedFrom, boundedPartialRecord, parseHosts, planShards, startupSeconds } = TestShards
import { whyLines } from '../src/test-select.ts'

/**
 * A landing's unit run under a budget: the files closest to the change run, the rest is deferred to main's full run, and
 * no file over the per-file cap runs in a gate. In-process: the selection, the recorded times and the sources are given.
 */

const seconds = new Map([
  ['plugins/a/test/a.test.ts', 2],
  ['apps/cli/test/command-table.test.ts', 11],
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

const cut = (input: {
  readonly budgetSeconds: number
  readonly changed?: ReadonlyArray<string>
  readonly fileOverheadSeconds?: number
  readonly redBefore?: ReadonlySet<string>
  readonly deferOthers?: boolean
  readonly far?: ReadonlyArray<string>
  readonly wall?: Parameters<typeof budgeted>[0]['wall']
}) =>
  budgeted({
    selection: { ...selection, ...(input.far === undefined ? {} : { far: input.far }) },
    wall: input.wall,
    redBefore: input.redBefore,
    changed: input.changed ?? ['plugins/a/src/thing.ts', 'plugins/a/test/a.test.ts'],
    durations: { seconds, unknownSeconds: 3 },
    budgetSeconds: input.budgetSeconds,
    maxFileSeconds: 90,
    fileOverheadSeconds: input.fileOverheadSeconds ?? 0,
    deferOthers: input.deferOthers,
    text: file => Effect.succeed(sources.get(file) ?? ''),
  })

describe('a budgeted landing run', () => {
  it.effect('runs the touched test, the tree guards, the package and the direct importers before the rest, until the budget is spent', () =>
    Effect.gen(function* () {
      const answer = yield* cut({ budgetSeconds: 10 })
      expect(answer.files).toEqual([
        'apps/cli/test/command-table.test.ts',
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

  it.effect('spends the budget first on what an earlier gate saw red, and never runs a file the change did not select for it', () =>
    Effect.gen(function* () {
      const redBefore = new Set(['apps/web/test/far.test.ts', 'docs/test/catalog-projection.test.ts', 'plugins/z/test/not-selected.test.ts'])
      const answer = yield* cut({ budgetSeconds: 10, redBefore })
      // The far file (6 s) goes before the package's (5 s) and the importer (4 s): the first fits no more, the second does.
      expect(answer.files).toEqual([
        'apps/cli/test/command-table.test.ts',
        'apps/web/test/far.test.ts',
        'apps/web/test/imports-thing.test.ts',
        'plugins/a/test/a.test.ts',
      ])
      expect(answer.deferred?.files).toEqual(['docs/test/catalog-projection.test.ts', 'plugins/a/test/b.test.ts'])
    }),
  )

  it.effect('spends the budget first on a test main saw red after a gate cut it, and only when the change selects it', () =>
    Effect.gen(function* () {
      const cutThenRed = 'plugins/runs/test/runs-storage.test.ts'
      const files = [...seconds.keys()].sort()
      const run = (selected: ReadonlyArray<string>) =>
        budgeted({
          selection: { ...selection, files: selected },
          changed: ['plugins/a/src/thing.ts'],
          durations: { seconds: new Map([...seconds, [cutThenRed, 9]]), unknownSeconds: 3 },
          redBefore: new Set(['apps/web/test/far.test.ts']),
          budgetSeconds: 10,
          maxFileSeconds: 90,
          fileOverheadSeconds: 0,
          text: file => Effect.succeed(sources.get(file) ?? ''),
        })

      expect((yield* run([...files, cutThenRed])).files).toEqual(['apps/cli/test/command-table.test.ts', cutThenRed])
      expect((yield* run(files)).files).not.toContain(cutThenRed)
    }),
  )

  it.effect('runs a file written imports connect to the change before a shorter one only the boot of every plugin does', () =>
    Effect.gen(function* () {
      const boots = 'apps/web/test/imports-thing.test.ts'
      const connected = 'apps/web/test/far.test.ts'
      const input = { changed: ['plugins/z/src/other.ts'], budgetSeconds: 13 }
      // a (2 s), the shorter boot (4 s) and b (5 s) leave no room for the connected file (6 s) until the boot goes last.
      expect((yield* cut(input)).files).not.toContain(connected)
      const answer = yield* cut({ ...input, far: [boots] })
      expect(answer.files).toContain(connected)
      expect(answer.deferred?.files).toContain(boots)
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
      expect(answer.files).toEqual(['apps/cli/test/command-table.test.ts', 'apps/web/test/imports-thing.test.ts', 'plugins/a/test/a.test.ts'])
      expect(answer.deferred?.files).toEqual(['apps/web/test/far.test.ts', 'docs/test/catalog-projection.test.ts', 'plugins/a/test/b.test.ts'])
      expect(answer.deferred?.seconds).toBe(307)
    }),
  )

  it.effect('bounds the whole run by wall time over the hosts, touched files and guards included, and estimates the split', () =>
    Effect.gen(function* () {
      // One host at 1 worker × 1.5 speed delivers 1 recorded s per wall s: 10 s of wall after startup holds 10 recorded s.
      const hosts = [{ name: 'solo', workers: 1, speed: 1.5 }]
      const answer = yield* cut({ budgetSeconds: 10_000, wall: { seconds: startupSeconds + 10, hosts } })
      // The touched test (2 s) fits, the 11 s guard does not; then the package's other test (5 s), and nothing after it.
      expect(answer.files).toEqual(['plugins/a/test/a.test.ts', 'plugins/a/test/b.test.ts'])
      expect(answer.deferred?.files).toContain('apps/cli/test/command-table.test.ts')
      expect(answer.estimate).toEqual({ wallSeconds: startupSeconds + 7, hosts: [{ name: 'solo', workers: 1, files: 2, seconds: 7 }] })
    }),
  )

  it.effect('runs the direct tests first, nearest first, past the budget and the predicted wall, and names the ones left out', () =>
    Effect.gen(function* () {
      const [one, two, late] = ['apps/web/test/one.test.ts', 'apps/web/test/two.test.ts', 'apps/web/test/late.test.ts'] as const
      const times = new Map([...seconds, [one, 20], [two, 10], [late, 30]])
      const run = (input: { readonly wall?: number; readonly times?: ReadonlyMap<string, number> }) =>
        budgeted({
          selection: { ...selection, files: [...selection.files, one, two, late].sort(), close: { [two]: 2, [late]: 3, [one]: 1 } },
          changed: ['plugins/a/src/thing.ts'],
          durations: { seconds: input.times ?? times, unknownSeconds: 3 },
          budgetSeconds: 5,
          wall: input.wall === undefined ? undefined : { seconds: startupSeconds + input.wall, hosts: [{ name: 'solo', workers: 1, speed: 1.5 }] },
          maxFileSeconds: 90,
          fileOverheadSeconds: 0,
          text: () => Effect.succeed(''),
        })
      // 75 recorded s: the guard (11), the direct ones (60), and the budget still holds the package's own 2.
      const walled = yield* run({ wall: 75 })
      expect(walled.files).toEqual(['apps/cli/test/command-table.test.ts', one, two, late, 'plugins/a/test/a.test.ts'].sort())
      expect(walled.direct).toEqual({ count: 3, seconds: 60, left: [], untimed: [] })
      // A prediction that holds the guard and one of them cuts none of them, only what is weaker.
      const tight = yield* run({ wall: 32 })
      expect(tight.files).toEqual(['apps/cli/test/command-table.test.ts', one, two, late].sort())
      expect(tight.direct?.left).toEqual([])
      const slow = yield* run({ wall: 100, times: new Map([...times, [late, 91]]) })
      expect(slow.direct?.left).toEqual([late])
      // Without a wall nothing else bounds them, so the budget does.
      expect((yield* run({})).direct?.left).toEqual([one, two, late])
      const unknown = yield* run({ wall: 100, times: new Map([...times].filter(([file]) => file !== one)) })
      expect(unknown.direct).toEqual({ count: 3, seconds: 40, left: [], untimed: [one] })
    }),
  )

  it.effect('keeps a direct test past the predicted wall when it also reads what changed, and one that failed an earlier gate', () =>
    Effect.gen(function* () {
      const [reads, failed, far] = ['apps/web/test/reads.test.ts', 'apps/web/test/failed.test.ts', 'apps/web/test/far-reader.test.ts'] as const
      const answer = yield* budgeted({
        selection: {
          ...selection,
          files: [...selection.files, reads, failed, far].sort(),
          close: { [reads]: 1 },
          why: { [reads]: ['imports plugins/a/src/thing.ts', 'traced plugins/a/src/thing.ts'], [far]: ['traced plugins/a/src/thing.ts'] },
        },
        changed: ['plugins/a/src/thing.ts'],
        durations: { seconds: new Map([...seconds, [reads, 20], [failed, 20], [far, 20]]), unknownSeconds: 3 },
        budgetSeconds: 900,
        redBefore: new Set([failed]),
        // The guard (11 s) alone fills it.
        wall: { seconds: startupSeconds + 11, hosts: [{ name: 'solo', workers: 1, speed: 1.5 }] },
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(answer.files).toEqual(['apps/cli/test/command-table.test.ts', failed, reads].sort())
      expect(answer.direct?.left).toEqual([])
    }),
  )

  it('splits files over hosts by duration so the slowest host sets the wall', () => {
    const hosts = parseHosts('# name target port cores max-workers speed\nfast local 22 10 3 1\nslow ssh 22 4 3 0.5\nbroken x\n')
    expect(hosts).toEqual([
      { name: 'fast', workers: 3, speed: 1 },
      { name: 'slow', workers: 3, speed: 0.5 },
    ])
    const costs = new Map([
      ['a', 8],
      ['b', 4],
      ['c', 2],
      ['d', 2],
    ])
    const plan = planShards({ files: [...costs.keys()], costOf: file => costs.get(file) ?? 0, hosts })
    expect(plan.hosts.map(host => host.seconds)).toEqual([12, 4])
    expect(plan.wallSeconds).toBe(startupSeconds + 6)
  })

  it.effect('runs a file that spells a string the change moved before its nearer neighbours', () =>
    Effect.gen(function* () {
      const answer = yield* budgeted({
        selection: { ...selection, why: { 'apps/web/test/far.test.ts': ['imports plugins/a/src/thing.ts', "spells 'drafts.cursor'"] } },
        changed: ['plugins/a/src/thing.ts'],
        durations: { seconds, unknownSeconds: 3 },
        budgetSeconds: 6,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(answer.files).toEqual(['apps/cli/test/command-table.test.ts', 'apps/web/test/far.test.ts'])
    }),
  )

  it.effect('runs a file that reads the changed file, or is two imports from it, before a shorter file far from it', () =>
    Effect.gen(function* () {
      const cutTo = (linked: Partial<typeof selection & { why: Record<string, ReadonlyArray<string>>; close: Record<string, 1 | 2 | 3> }>) =>
        budgeted({
          selection: { ...selection, ...linked },
          changed: ['scripts/run.sh'],
          durations: { seconds, unknownSeconds: 3 },
          budgetSeconds: 6,
          maxFileSeconds: 90,
          fileOverheadSeconds: 0,
          text: () => Effect.succeed(''),
        })
      const expected = ['apps/cli/test/command-table.test.ts', 'apps/web/test/far.test.ts']
      expect((yield* cutTo({ why: { 'apps/web/test/far.test.ts': ['traced scripts/run.sh'] } })).files).toEqual(expected)
      expect((yield* cutTo({ why: { 'apps/web/test/far.test.ts': ['marks scripts/run.sh'] } })).files).toEqual(expected)
      expect((yield* cutTo({ close: { 'apps/web/test/far.test.ts': 2 } })).files).toEqual(expected)
      expect((yield* cutTo({})).files).not.toContain('apps/web/test/far.test.ts')
    }),
  )

  it.effect("runs a file that reads the changed file before the package's own tests, and one that imports the package before the rest", () =>
    Effect.gen(function* () {
      const cutTo = (budgetSeconds: number, source: string, why: Record<string, ReadonlyArray<string>> = {}) =>
        budgeted({
          selection: { ...selection, why },
          changed: ['plugins/a/src/thing.ts'],
          durations: { seconds, unknownSeconds: 3 },
          budgetSeconds,
          maxFileSeconds: 90,
          fileOverheadSeconds: 0,
          text: file => Effect.succeed(file === 'apps/web/test/far.test.ts' ? source : ''),
        })
      const far = 'apps/web/test/far.test.ts'
      expect((yield* cutTo(6, '', { [far]: ['imports plugins/a/src/thing.ts', 'traced plugins/a/src/thing.ts'] })).files).toContain(far)
      // The package's own files take 7 s; 6 s are left for this file (6 s) or the unconnected one (4 s).
      expect((yield* cutTo(13, `import { a } from '@notrecode/a/contracts'\n`)).files).toContain(far)
      expect((yield* cutTo(13, `import { a } from '@notrecode/abc'\n`)).files).not.toContain(far)
    }),
  )

  it.effect("gives readers of a changed path a share of the budget, the rarest path first, then the package's own tests, then the other readers", () =>
    Effect.gen(function* () {
      const readers = [1, 2, 3, 4].map(index => `apps/web/test/reader-${String(index)}.test.ts`)
      const own = 'plugins/a/test/own.test.ts'
      const rest = 'apps/web/test/rest.test.ts'
      const cutTo = (budgetSeconds: number) =>
        Effect.map(
          budgeted({
            selection: {
              _tag: 'Selected' as const,
              files: [...readers, own, rest],
              recorded: 6,
              unrecorded: [],
              // A joined reason counts by its paths: `b.json` has one reader, the last.
              why: Object.fromEntries(readers.map((file, index) => [file, [index === 3 ? 'traced a.json, b.json' : 'traced a.json']])),
            },
            changed: ['plugins/a/src/thing.ts'],
            durations: { seconds: new Map([...readers.map(file => [file, 2] as const), [own, 12], [rest, 1]]), unknownSeconds: 3 },
            budgetSeconds,
            maxFileSeconds: 90,
            fileOverheadSeconds: 0,
            text: () => Effect.succeed(''),
          }),
          answer => answer.files,
        )
      // 15 % of 14 s is one reader of 2 s; the package takes the other 12 s.
      expect(yield* cutTo(14), 'the rarest reader and the package').toEqual([readers[3], own])
      expect(yield* cutTo(20), 'the other readers before the rest').toEqual([...readers, own])
      expect(yield* cutTo(21), 'then the rest').toEqual([...readers, rest, own])
    }),
  )

  it.effect.each(['table-reader', 'web-build', 'folder-loader plugins/a/src/ui-metadata.ts', 'fallback plugins/a/rows.json', 'probed plugins/a/rows.json'])(
    'runs a file selected as "%s" with the readers, before the package\'s own tests',
    reason =>
      Effect.gen(function* () {
        const far = 'apps/web/test/far.test.ts'
        const answer = yield* budgeted({
          selection: { ...selection, why: { [far]: [reason] } },
          changed: ['plugins/a/src/thing.ts'],
          durations: { seconds, unknownSeconds: 3 },
          // The package's own files take 7 s, so this reader (6 s) runs only when it comes before them.
          budgetSeconds: 6,
          maxFileSeconds: 90,
          fileOverheadSeconds: 0,
          text: () => Effect.succeed(''),
        })
        expect(answer.files).toEqual([far, 'apps/cli/test/command-table.test.ts'].sort())
      }),
  )

  it.effect('says why each deferred file was selected and why it was deferred', () =>
    Effect.gen(function* () {
      const answer = yield* budgeted({
        selection: { ...selection, why: { 'apps/web/test/far.test.ts': ['imports plugins/a/src/thing.ts'] } },
        changed: ['plugins/a/src/thing.ts'],
        durations: { seconds, unknownSeconds: 3 },
        budgetSeconds: 0,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(whyLines(answer)).toContain('deferred apps/web/test/far.test.ts: over the bound (selected by imports plugins/a/src/thing.ts)')
      expect(whyLines(answer)).toContain('deferred docs/test/catalog-projection.test.ts: over the per-file cap (selected by ?)')
    }),
  )

  it.effect('a refusal is never the whole project: the touched test and the guards run, the rest is deferred with the reason', () =>
    Effect.gen(function* () {
      const answer = yield* budgeted({
        selection: boundedFrom({ refused: { _tag: 'Full', reason: 'toolchain', paths: ['vitest.config.ts'] }, universe: [...seconds.keys()] }),
        changed: ['vitest.config.ts', 'plugins/a/test/a.test.ts'],
        durations: { seconds, unknownSeconds: 3 },
        budgetSeconds: 0,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(answer.files).toEqual(['apps/cli/test/command-table.test.ts', 'plugins/a/test/a.test.ts'])
      expect(answer.bounded).toEqual({ reason: 'toolchain', paths: ['vitest.config.ts'] })
      expect(whyLines(answer)).toContain('deferred apps/web/test/far.test.ts: over the bound (selected by bounded toolchain vitest.config.ts)')
    }),
  )

  it.effect('a refusal runs what the record connects to the change before the rest of the project, whatever its package', () =>
    Effect.gen(function* () {
      const far = 'apps/web/test/far.test.ts'
      const answer = yield* budgeted({
        selection: boundedFrom({
          refused: { _tag: 'Full', reason: 'toolchain', paths: ['vitest.config.ts'], why: { [far]: ['imports plugins/a/src/thing.ts'] } },
          universe: [...seconds.keys()],
        }),
        changed: ['vitest.config.ts', 'plugins/a/src/thing.ts'],
        durations: { seconds, unknownSeconds: 3 },
        // Beside the guard, which the budget does not count, room for this file (6 s) or for both of the changed package (7 s).
        budgetSeconds: 7,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(answer.files).toEqual(['apps/cli/test/command-table.test.ts', far])
    }),
  )

  it.effect('leaves the files nothing connects to the change out when asked, however much budget is left', () =>
    Effect.gen(function* () {
      expect((yield* cut({ budgetSeconds: 10_000 })).files).toContain('apps/web/test/far.test.ts')
      const answer = yield* cut({ budgetSeconds: 10_000, deferOthers: true })
      expect(answer.files).toEqual([
        'apps/cli/test/command-table.test.ts',
        'apps/web/test/imports-thing.test.ts',
        'plugins/a/test/a.test.ts',
        'plugins/a/test/b.test.ts',
      ])
      expect(answer.deferred?.files).toContain('apps/web/test/far.test.ts')
      expect(answer.deferred?.refill).toEqual(['apps/web/test/far.test.ts'])
    }),
  )

  it.effect('names as left out with room to spare exactly what the filled budget would have run on top', () =>
    Effect.gen(function* () {
      for (const budgetSeconds of [0, 5, 10, 20, 10_000]) {
        const filled = yield* cut({ budgetSeconds })
        const answer = yield* cut({ budgetSeconds, deferOthers: true })
        expect([...answer.files, ...(answer.deferred?.refill ?? [])].sort()).toEqual(filled.files)
      }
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

  it.effect('treats a record with more unrecorded files than the budget as no record, keeping connected files before the sample', () =>
    Effect.gen(function* () {
      const touched = 'plugins/a/test/a.test.ts'
      const guard = 'apps/cli/test/command-table.test.ts'
      const connected = 'plugins/b/test/connected.test.ts'
      const sample = ['plugins/c/test/sample-one.test.ts', 'plugins/c/test/sample-two.test.ts', 'plugins/c/test/sample-three.test.ts']
      const selection = {
        _tag: 'Selected' as const,
        files: [touched, guard, connected, ...sample].sort(),
        recorded: 3,
        unrecorded: [...sample].sort(),
        added: ['table-readers' as const],
        inert: [{ path: 'docs/note.md', why: 'docs-only' as const }],
        why: {
          [touched]: ['changed plugins/a/test/a.test.ts'],
          [guard]: ['tree-guard'],
          [connected]: ['imports plugins/a/src/thing.ts'],
          ...Object.fromEntries(sample.map(file => [file, ['unrecorded']])),
        },
      }
      const record = new Map([
        [touched, 2],
        [guard, 11],
        [connected, 4],
      ])
      const bounded = boundedPartialRecord({ selection, changed: ['plugins/a/src/thing.ts', touched], budgetSeconds: 4, unknownSeconds: 3 })
      expect(bounded.bounded).toEqual({ reason: 'no-record', paths: [] })
      expect(bounded.files).toEqual(selection.files)
      expect(bounded.unrecorded).toEqual([])
      expect(bounded.added).toEqual(['table-readers'])
      expect(bounded.inert).toEqual([{ path: 'docs/note.md', why: 'docs-only' }])
      expect(bounded.why?.[connected]).toEqual(['imports plugins/a/src/thing.ts'])
      for (const file of sample) expect(bounded.why?.[file]).toEqual(['bounded no-record'])
      const answer = yield* budgeted({
        selection: bounded,
        changed: ['plugins/a/src/thing.ts', touched],
        durations: { seconds: record, unknownSeconds: 3 },
        budgetSeconds: 4,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(answer.files).toEqual([guard, touched, connected].sort())
      expect(answer.deferred?.files).toEqual([...sample].sort())
      expect([...answer.files, ...(answer.deferred?.files ?? [])].sort()).toEqual(selection.files)
      const budgetedCost = answer.files.filter(file => file !== touched && file !== guard).reduce((sum, file) => sum + (record.get(file) ?? 3), 0)
      expect(budgetedCost).toBeLessThanOrEqual(4)
    }),
  )

  it.effect('runs a touched test file without a record even when the record is too partial to answer', () =>
    Effect.gen(function* () {
      const touched = 'plugins/a/test/new.test.ts'
      const others = ['plugins/a/test/one.test.ts', 'plugins/a/test/two.test.ts', 'plugins/a/test/three.test.ts']
      const unrecorded = [touched, ...others].sort()
      const selection = {
        _tag: 'Selected' as const,
        files: unrecorded,
        recorded: 0,
        unrecorded,
        why: Object.fromEntries(unrecorded.map(file => [file, ['unrecorded']])),
      }
      const bounded = boundedPartialRecord({ selection, changed: ['plugins/a/src/new.ts', touched], budgetSeconds: 0, unknownSeconds: 3 })
      expect(bounded.bounded).toEqual({ reason: 'no-record', paths: [] })
      const answer = yield* budgeted({
        selection: bounded,
        changed: ['plugins/a/src/new.ts', touched],
        durations: { seconds: new Map(), unknownSeconds: 3 },
        budgetSeconds: 0,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(answer.files).toEqual([touched])
      expect(answer.deferred?.files).toEqual([...others].sort())
    }),
  )

  it.effect('keeps a record with only a few unrecorded files, which still always run', () =>
    Effect.gen(function* () {
      const recorded = 'plugins/a/test/a.test.ts'
      const unrecorded = ['plugins/a/test/u-one.test.ts', 'plugins/a/test/u-two.test.ts']
      const selection = {
        _tag: 'Selected' as const,
        files: [recorded, ...unrecorded].sort(),
        recorded: 1,
        unrecorded: [...unrecorded].sort(),
        why: {
          [recorded]: ['changed plugins/a/test/a.test.ts'],
          ...Object.fromEntries(unrecorded.map(file => [file, ['unrecorded']])),
        },
      }
      const kept = boundedPartialRecord({ selection, changed: ['plugins/a/src/thing.ts'], budgetSeconds: 10, unknownSeconds: 3 })
      expect(kept).toBe(selection)
      expect(boundedPartialRecord({ selection, changed: ['plugins/a/src/thing.ts'], budgetSeconds: 6, unknownSeconds: 3 })).toBe(selection)
      const answer = yield* budgeted({
        selection: kept,
        changed: [],
        durations: { seconds: new Map([[recorded, 20]]), unknownSeconds: 3 },
        budgetSeconds: 10,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(answer.files).toEqual([...unrecorded].sort())
      expect(answer.recorded).toBe(0)
      expect(answer.deferred?.files).toEqual([recorded])
    }),
  )

  it('keeps the real reasons of an unrecorded file and gives the bounded reason only to one with no reason left', () => {
    const marks = 'plugins/c/test/marks.test.ts'
    const plain = 'plugins/c/test/plain.test.ts'
    const more = ['plugins/c/test/more-one.test.ts', 'plugins/c/test/more-two.test.ts']
    const unrecorded = [marks, plain, ...more].sort()
    const selection = {
      _tag: 'Selected' as const,
      files: unrecorded,
      recorded: 0,
      unrecorded,
      why: {
        [marks]: ['unrecorded', 'marks plugins/a/src/thing.ts'],
        [plain]: ['unrecorded'],
        ...Object.fromEntries(more.map(file => [file, ['unrecorded']])),
      },
    }
    const bounded = boundedPartialRecord({ selection, changed: ['plugins/a/src/thing.ts'], budgetSeconds: 4, unknownSeconds: 3 })
    expect(bounded.bounded).toEqual({ reason: 'no-record', paths: [] })
    expect(bounded.why?.[marks]).toEqual(['marks plugins/a/src/thing.ts'])
    expect(bounded.why?.[plain]).toEqual(['bounded no-record'])
    for (const file of more) expect(bounded.why?.[file]).toEqual(['bounded no-record'])
  })

  it.effect("keeps an unrecorded test of a touched package in that package's tier, inside the budget and before loosely linked recorded files", () =>
    Effect.gen(function* () {
      const touched = 'plugins/a/test/new.test.ts'
      const loose = Array.from({ length: 12 }, (_, index) => `plugins/b/test/loose-${String(index).padStart(2, '0')}.test.ts`)
      const distant = ['plugins/c/test/sample-one.test.ts', 'plugins/c/test/sample-two.test.ts']
      const selection = {
        _tag: 'Selected' as const,
        files: [touched, ...distant, ...loose].sort(),
        recorded: loose.length,
        unrecorded: [touched, ...distant].sort(),
        why: {
          [touched]: ['unrecorded'],
          ...Object.fromEntries(distant.map(file => [file, ['unrecorded']])),
          ...Object.fromEntries(loose.map(file => [file, ['imports plugins/a/src/thing.ts']])),
        },
      }
      const bounded = boundedPartialRecord({ selection, changed: ['plugins/a/src/thing.ts'], budgetSeconds: 3, unknownSeconds: 3 })
      expect(bounded.unrecorded).toEqual([])
      expect(bounded.why?.[touched]).toEqual(['unrecorded'])
      expect(bounded.why?.[distant[0] ?? '']).toEqual(['bounded no-record'])
      const answer = yield* budgeted({
        selection: bounded,
        changed: ['plugins/a/src/thing.ts'],
        durations: { seconds: new Map(loose.map(file => [file, 2] as const)), unknownSeconds: 3 },
        budgetSeconds: 3,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      expect(answer.files).toEqual([touched])
      expect(answer.deferred?.files).toContain(loose[0])
    }),
  )

  it.effect("keeps 120 s of a touched package's unrecorded tests plus connected recorded files at or under a 120 s budget", () =>
    Effect.gen(function* () {
      const touched = Array.from({ length: 40 }, (_, index) => `plugins/a/test/many-${String(index).padStart(2, '0')}.test.ts`)
      const outside = 'plugins/c/test/outside.test.ts'
      const connected = Array.from({ length: 10 }, (_, index) => `plugins/b/test/connected-${String(index).padStart(2, '0')}.test.ts`)
      const selection = {
        _tag: 'Selected' as const,
        files: [...touched, outside, ...connected].sort(),
        recorded: connected.length,
        unrecorded: [...touched, outside].sort(),
        why: {
          ...Object.fromEntries(touched.map(file => [file, ['unrecorded']])),
          [outside]: ['unrecorded'],
          ...Object.fromEntries(connected.map(file => [file, ['imports plugins/a/src/thing.ts']])),
        },
      }
      const bounded = boundedPartialRecord({ selection, changed: ['plugins/a/src/thing.ts'], budgetSeconds: 120, unknownSeconds: 3 })
      const times = new Map(connected.map(file => [file, 12] as const))
      const answer = yield* budgeted({
        selection: bounded,
        changed: ['plugins/a/src/thing.ts'],
        durations: { seconds: times, unknownSeconds: 3 },
        budgetSeconds: 120,
        maxFileSeconds: 90,
        fileOverheadSeconds: 0,
        text: () => Effect.succeed(''),
      })
      const spent = answer.files.reduce((sum, file) => sum + (times.get(file) ?? 3), 0)
      expect(spent).toBeLessThanOrEqual(120)
      expect(bounded.unrecorded).toEqual([])
      expect(bounded.why?.[touched[0] ?? '']).toEqual(['unrecorded'])
      expect(bounded.why?.[outside]).toEqual(['bounded no-record'])
      expect(answer.files).toEqual(touched.sort())
      expect(answer.deferred?.files).toEqual([...connected, outside].sort())
    }),
  )
})
