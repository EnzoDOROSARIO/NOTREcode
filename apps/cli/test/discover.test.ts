import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { DiscoverAnswer, DiscoverListing } from '@maocode/plugin-manager/cli/discover'
import { type CliResult, recordOutput, runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * `mao plugins discover`: the catalog projection the web Discover panel and the setup app read, joined with this
 * installation's own switch for each built-in (`plans/work/discover.v2026-11-27.md`, chunk H). Every case drives the real
 * CLI on a scratch home, so what it prints is what a person reads; the catalog below is a fixture of that projection,
 * because a checkout only holds one after `node --run docs:build`.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout = 60_000) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** One feature a `features.json` declares, as the projection carries it. */
interface FixtureFeature {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly surfaces: ReadonlyArray<string>
  readonly missing: ReadonlyArray<string>
}

/** The fields this command reads of one `catalog-projection.json` entry, plus the two a real page also carries. */
interface FixturePage {
  readonly id: string
  readonly source: 'builtin'
  readonly description: string
  readonly pitch: string | null
  readonly readme: string | null
  readonly version: string | null
  readonly enabledByDefault: boolean
  readonly permissions: ReadonlyArray<string>
  readonly operations: ReadonlyArray<string>
  readonly settings: ReadonlyArray<string>
  readonly keySettings: ReadonlyArray<{ readonly key: string; readonly text: string }>
  readonly useCases: ReadonlyArray<string>
  readonly screenshots: ReadonlyArray<unknown>
  readonly recordings: ReadonlyArray<unknown>
  readonly features: ReadonlyArray<FixtureFeature>
  readonly featuresSource: 'declared' | 'page-only' | 'none'
  readonly missing: ReadonlyArray<string>
}

/** One entry of `catalog-projection.json`, with the fields this command reads and the ones a real page also carries. */
const entry = (id: string, fields: Partial<FixturePage>): FixturePage => ({
  id,
  source: 'builtin',
  description: `${id} does a thing`,
  pitch: null,
  readme: null,
  version: '1.0.0',
  enabledByDefault: true,
  permissions: [],
  operations: [`${id}.list`],
  settings: [],
  keySettings: [],
  useCases: [],
  screenshots: [],
  recordings: [],
  features: [],
  featuresSource: 'none',
  missing: [],
  ...fields,
})

/** Two built-ins: one with a feature and key settings, one whose page lists a task and nothing else. */
const projection = {
  version: 1,
  entries: [
    entry('reviews', {
      description: 'Review gates and approval envelopes.',
      pitch: 'Review gates: a run ends in review with its diff, files, commands and tests, and waits for a person or a reviewer agent to decide.',
      settings: ['reviews.mode', 'reviews.agents'],
      keySettings: [
        { key: 'reviews.mode', text: 'who reviews a finished run: off, a human, an agent, or an agent then a human.' },
        { key: 'reviews.integrateOnAccept', text: 'integrate the thread workspace onto the base bookmark when a review is accepted.' },
      ],
      features: [
        {
          id: 'review-gates',
          title: 'A run ends in review',
          summary: 'its diff, files, commands and tests wait for a decision',
          surfaces: ['cli', 'web'],
          missing: ['evidence'],
        },
      ],
    }),
    entry('goals', {
      description: 'One goal with rounds, kept in view.',
      pitch: 'Keep a goal in view while you work.',
      enabledByDefault: false,
      useCases: ['a long refactor you want to finish in one go'],
    }),
  ],
  media: [],
}

/** The projection written where a run can read it, and the file its `--catalog` names. */
const writeCatalog = (dirs: Scratch, data: typeof projection = projection) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const file = path.join(dirs.root, 'catalog-projection.json')
    yield* dirs.writeFile(file, JSON.stringify(data))
    return file
  })

const run = (dirs: Scratch, args: ReadonlyArray<string>): Effect.Effect<CliResult> => runCliIn({ home: dirs.home, project: dirs.project, args })

/** The installation home as bytes, so a command either changed it or it did not (the `help-no-boot` measure). */
const snapshot = (directory: string): Effect.Effect<ReadonlyArray<string>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const walk = (current: string): Effect.Effect<ReadonlyArray<string>, unknown, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function* () {
        const entries = (yield* fs.readDirectory(current)).sort()
        const parts = yield* Effect.forEach(
          entries,
          name => {
            const file = path.join(current, name)
            return Effect.flatMap(fs.stat(file), info =>
              info.type === 'Directory'
                ? walk(file)
                : Effect.map(fs.readFile(file), bytes => [
                    `${path.relative(directory, file)}:${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`,
                  ]),
            )
          },
          { concurrency: 'unbounded' },
        )
        return parts.flat()
      })
    return yield* walk(directory)
  })

describe('mao plugins discover', () => {
  live('a query lists the one built-in whose name, task or feature it matches, with its switch state', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const catalog = yield* writeCatalog(dirs)
      const listed = yield* run(dirs, ['plugins', 'discover', 'review', '--catalog', catalog])
      assert.isTrue(listed.success, listed.output)
      const rows = listed.stdout.trimEnd().split('\n')
      assert.strictEqual(rows.length, 1, `one row for one match: ${listed.output}`)
      assert.match(rows[0] ?? '', /^● reviews +on +Review gates: a run ends in review/u)
      assert.isAtMost((rows[0] ?? '').length, 80, `one row fits a pipe's 80 columns: ${rows[0]}`)
      assert.include(listed.stderr, '1 of 1 on')

      // The task a page lists, and the words of a feature, are matches too: neither is the plugin's name.
      const byTask = yield* run(dirs, ['plugins', 'discover', 'refactor', '--catalog', catalog])
      assert.isTrue(byTask.success, byTask.output)
      assert.match(byTask.stdout, /^○ goals +off +Keep a goal in view while you work\.$/mu)
      const byFeature = yield* run(dirs, ['plugins', 'discover', 'diff', '--catalog', catalog])
      assert.isTrue(byFeature.success, byFeature.output)
      assert.match(byFeature.stdout, /\breviews\b/u)
      assert.notInclude(byFeature.stdout, 'goals', `a feature's words match its own plugin: ${byFeature.output}`)
    }),
  )

  live('this installation’s own switch decides on and off, and the next command follows it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const catalog = yield* writeCatalog(dirs)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.writeFileString(
        path.join(dirs.home, 'config.json'),
        `${JSON.stringify({ plugins: { builtin: { reviews: { enabled: false }, goals: { enabled: true } } } })}\n`,
      )
      const listed = yield* run(dirs, ['plugins', 'discover', '--catalog', catalog])
      assert.isTrue(listed.success, listed.output)
      for (const line of listed.stdout.trimEnd().split('\n')) assert.isAtMost(line.length, 80, `a list row fits 80 columns: ${line}`)
      assert.match(listed.stdout, /^○ reviews +off /mu, `the installation turned reviews off: ${listed.output}`)
      assert.match(listed.stdout, /^● goals +on /mu, `and turned goals on: ${listed.output}`)

      const detail = yield* run(dirs, ['plugins', 'discover', 'reviews', '--catalog', catalog])
      assert.isTrue(detail.success, detail.output)
      assert.include(detail.stdout, 'next      mao plugins enable reviews')
      assert.include(detail.stderr, 'it is built in and this installation has it off')
    }),
  )

  live('an id shows its features, key settings and the command that comes next', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const catalog = yield* writeCatalog(dirs)
      const detail = yield* run(dirs, ['plugins', 'discover', 'reviews', '--catalog', catalog])
      assert.isTrue(detail.success, detail.output)
      assert.include(detail.stdout, '● reviews 1.0.0 · on')
      assert.include(detail.stdout, 'features (1)')
      assert.include(detail.stdout, 'review-gates')
      assert.include(detail.stdout, 'A run ends in review: its diff, files, commands and tests wait for a decision')
      assert.include(detail.stdout, 'key settings')
      assert.include(detail.stdout, 'who reviews a finished run')
      assert.include(detail.stdout, 'next      mao plugins info reviews')
    }),
  )

  live('an unknown query says so and names the bare command and the one that installs', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const catalog = yield* writeCatalog(dirs)
      const missing = yield* run(dirs, ['plugins', 'discover', 'codegen', '--catalog', catalog])
      assert.isTrue(missing.success, missing.output)
      assert.include(missing.stdout, 'no plugin matches "codegen"')
      assert.include(missing.stderr, 'mao plugins discover;')
      assert.include(missing.stderr, 'mao plugins add <id>')
    }),
  )

  live('--json is one stable shape for the list and one for a plugin', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const catalog = yield* writeCatalog(dirs)
      const listed = yield* run(dirs, ['plugins', 'discover', '--json', '--catalog', catalog])
      assert.isTrue(listed.success, listed.output)
      const listing = Schema.decodeUnknownSync(Schema.fromJsonString(DiscoverListing))(listed.stdout)
      assert.strictEqual(listing.catalog, catalog, 'the answer names the catalog it read')
      assert.deepStrictEqual(
        listing.entries.map(row => [row.id, row.state, row.chosen]),
        [
          ['reviews', 'on', false],
          ['goals', 'off', false],
        ],
      )
      assert.deepStrictEqual(listing.entries[0]?.features, ['review-gates'])

      const one = yield* run(dirs, ['plugins', 'discover', 'goals', '--json', '--catalog', catalog])
      assert.isTrue(one.success, one.output)
      const answer = Schema.decodeUnknownSync(Schema.fromJsonString(DiscoverAnswer))(one.stdout)
      assert.strictEqual(answer.catalog, catalog)
      assert.strictEqual(answer.entry.id, 'goals')
      assert.strictEqual(answer.entry.state, 'off')
      assert.deepStrictEqual(answer.entry.useCases, ['a long refactor you want to finish in one go'])
      assert.deepStrictEqual(answer.entry.next, { command: 'mao plugins enable goals', why: 'it is built in and this installation has it off' })
    }),
  )

  live('it boots no runtime: a fresh home and project are byte-identical afterwards', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const catalog = yield* writeCatalog(dirs)
      const before = yield* snapshot(dirs.home)
      const listed = yield* run(dirs, ['plugins', 'discover', '--catalog', catalog])
      assert.isTrue(listed.success, listed.output)
      assert.notInclude(listed.stderr, 'not loaded', 'a catalog read is not a boot: no plugin warning on stderr')
      assert.deepStrictEqual(yield* snapshot(dirs.home), before, 'the home is byte-identical: no cache, no config, no database')
    }),
  )

  live('a checkout with no catalog is a refusal that names the build that writes one', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const path = yield* Path.Path
      const missing = yield* run(dirs, ['plugins', 'discover', '--catalog', path.join(dirs.root, 'nope.json')])
      assert.isFalse(missing.success)
      assert.include(missing.failure?.message ?? '', 'no catalog at')
      assert.include(missing.failure?.hint ?? '', 'node --run docs:build')
      assert.strictEqual(missing.exitCode, 4, 'a missing catalog is a missing file')
    }),
  )

  live('the recorded transcript of one session', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const catalog = yield* writeCatalog(dirs)
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(path.join(dirs.home, 'config.json'), `${JSON.stringify({ plugins: { builtin: { reviews: { enabled: false } } } })}\n`)
      const line = (command: string, result: CliResult) =>
        [
          `$ ${command}`,
          ...(result.output.trimEnd() === '' ? [] : [result.output.trimEnd()]),
          ...(result.success || result.failure === undefined ? [] : [`error: ${result.failure.message}`, `hint: ${result.failure.hint}`]),
        ].join('\n')
      const every = yield* run(dirs, ['plugins', 'discover', '--catalog', catalog])
      const matched = yield* run(dirs, ['plugins', 'discover', 'review', '--catalog', catalog])
      const detail = yield* run(dirs, ['plugins', 'discover', 'reviews', '--catalog', catalog])
      const nothing = yield* run(dirs, ['plugins', 'discover', 'codegen', '--catalog', catalog])
      for (const result of [every, matched, detail, nothing]) assert.isTrue(result.success, result.output)
      assert.include(nothing.stdout, 'no plugin matches "codegen"')
      yield* recordOutput({
        name: 'plugins-discover',
        command: 'mao plugins discover (one session: every built-in, a query, one page, no match)',
        text: [
          line('mao plugins discover --catalog <catalog>   # reviews turned off in this installation', every),
          line('mao plugins discover review --catalog <catalog>', matched),
          line('mao plugins discover reviews --catalog <catalog>', detail),
          line('mao plugins discover codegen --catalog <catalog>', nothing),
        ].join('\n\n'),
        replace: [
          [dirs.home, '<home>'],
          [dirs.project, '<project>'],
          [catalog, '<catalog>'],
        ],
      })
    }),
  )
})
