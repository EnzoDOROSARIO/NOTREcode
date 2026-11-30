import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { GodPlugins } from '../god-plugins.ts'

/**
 * `node tooling/composition/god-plugins.ts [--root <dir>] [--markdown]` is the ranking of the plugins that may hold more
 * than one separately swappable concern (`plans/work/composition-audit-2.md`). These hold it to its three verdicts: a
 * plugin past a threshold with no reviewed row fails, a reviewed one passes, and a row the tree no longer needs fails —
 * and the plan's rows are the ranking the sources produce, so the audit cannot drift from the code it describes.
 */
const repo = new URL('../../../', import.meta.url).pathname

/** `node tooling/composition/god-plugins.ts [...args]`: its exit code, and everything it printed. */
const check = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [path.join(repo, 'tooling/composition/god-plugins.ts'), ...args], { cwd: repo, stdin: 'ignore' }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      return { code: Number(yield* handle.exitCode), output: `${stdout}${stderr}` }
    }),
  )

/** One `defineOperation({…})` declaration per line: a plugin whose weight is exactly this many operations. */
const operations = (count: number): string =>
  Array.from({ length: count }, (_, index) => `export const op${index} = defineOperation({ id: 'fixture.op${index}', kind: 'query' })\n`).join('')

/**
 * A throwaway tree with one plugin per entry of `plugins`, and the allowlist it is judged against: the smallest thing
 * that can be past a threshold, so the test measures the check and not the repository. Scoped, and closed by the test
 * that reads it, so the child the test spawns still finds the directory.
 */
const fixture = (input: {
  readonly plugins: Readonly<Record<string, number>>
  readonly allow: ReadonlyArray<{ readonly plugin: string; readonly concerns: ReadonlyArray<string>; readonly verdict: 'split' | 'keep' }>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    for (const [name, count] of Object.entries(input.plugins)) {
      yield* fs.makeDirectory(path.join(root, 'plugins', name, 'src'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'plugins', name, 'package.json'), JSON.stringify({ name: `@maocode/${name}` }))
      yield* fs.writeFileString(
        path.join(root, 'plugins', name, 'src', 'operations.ts'),
        `import { defineOperation } from '@maocode/kernel'\n${operations(count)}`,
      )
    }
    yield* fs.makeDirectory(path.join(root, 'tooling/composition'), { recursive: true })
    yield* fs.writeFileString(
      path.join(root, 'tooling/composition/god-plugins.allow.json'),
      JSON.stringify({
        plugins: input.allow.map(row => ({ ...row, reason: `${row.plugin} is a fixture: one concern, kept so the check has a reviewed row.` })),
      }),
    )
    return root
  })

describe('god plugin ranking', () => {
  it.effect('ranks a plugin exactly at a threshold, and lets its row decide the verdict', () =>
    Effect.sync(() => {
      const at = { directory: 'plugins/at', lines: GodPlugins.maxSourceLines, operations: 0 }
      const under = { directory: 'plugins/under', lines: GodPlugins.maxSourceLines - 1, operations: GodPlugins.maxOperations - 1 }
      assert.isTrue(GodPlugins.measure(at))
      assert.isFalse(GodPlugins.measure(under))
      const judgement = GodPlugins.judge({
        weights: [at, under],
        allow: { plugins: [{ plugin: 'plugins/at', verdict: 'split', concerns: ['a', 'b'], reason: 'two parts, two adapters' }] },
      })
      assert.deepStrictEqual(
        judgement.ranked.map(row => `${row.directory} ${row.concerns.length} ${row.verdict}`),
        ['plugins/at 2 split'],
      )
      assert.deepStrictEqual(judgement.unlisted, [])
      assert.deepStrictEqual(judgement.stale, [])
    }),
  )

  it.effect('fails on a plugin past the operation threshold that no row reviews, and names it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* fixture({ plugins: { 'fixture-nine': 9 }, allow: [] })
        const result = yield* check(['--root', root])
        assert.strictEqual(result.code, 1, result.output)
        assert.include(result.output, 'unlisted: plugins/fixture-nine (10 lines, 9 operations)')
        assert.include(result.output, '1 plugin(s) past 1500 source lines or 8 operations have no reviewed row')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('passes once the plugin past a threshold has a reviewed row', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* fixture({
          plugins: { 'fixture-nine': 9, 'fixture-one': 1 },
          allow: [{ plugin: 'plugins/fixture-nine', concerns: ['one'], verdict: 'keep' }],
        })
        const result = yield* check(['--root', root])
        assert.strictEqual(result.code, 0, result.output)
        assert.include(result.output, 'god plugins: 1 over 1500 source lines or 8 operations, 0 with a seam worth cutting.')
        assert.include(result.output, 'keep  1 concern   plugins/fixture-nine (10 lines, 9 operations): one')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('fails on a row whose plugin is under both thresholds, so a landed split loses its row', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* fixture({ plugins: { 'fixture-one': 1 }, allow: [{ plugin: 'plugins/fixture-one', concerns: ['one'], verdict: 'keep' }] })
        const result = yield* check(['--root', root])
        assert.strictEqual(result.code, 1, result.output)
        assert.include(result.output, 'stale: plugins/fixture-one is under both thresholds')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reviews every plugin this repository has past a threshold', () =>
    Effect.gen(function* () {
      const result = yield* check([])
      assert.strictEqual(result.code, 0, result.output)
      assert.match(result.output, /god plugins: \d+ over 1500 source lines or 8 operations, \d+ with a seam worth cutting\./)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('lists the plan’s rows with the verdicts the sources measure, so the audit cannot drift from the code', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const table = yield* check(['--markdown'])
      assert.strictEqual(table.code, 0, table.output)
      const row = /\| \d+ \| `(plugins\/[a-z0-9-]+)` \| (\d+) \| (\d+) \| (\d+) \| (split|keep) \|/gu
      // Line and operation counts move with every landing (a batch grows its neighbours), so the plan pins which plugins
      // are past a threshold and each one's verdict; the counts in the table are the snapshot the audit was written from.
      const rowsOf = (text: string) => [...text.matchAll(row)].map(match => `${match[1]} ${match[5]}`).toSorted((left, right) => left.localeCompare(right))
      const measured = rowsOf(table.output)
      // A table the check cannot read would pass whichever way the plan is written: say what it covered.
      assert.isAbove(measured.length, 30, table.output)
      const plan = yield* fs.readFileString(path.join(repo, 'plans/work/composition-audit-2.md'))
      const documented = rowsOf(plan)
      assert.deepStrictEqual(
        documented,
        measured,
        'regenerate the ranking table in plans/work/composition-audit-2.md from `node tooling/composition/god-plugins.ts --markdown`',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
