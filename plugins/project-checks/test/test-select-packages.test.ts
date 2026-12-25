import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { TestSelectCore } from '../src/test-select.ts'

/**
 * What an edit to a package's manifest reaches, and what a toolchain edit beside other files leaves known. On 2026-12-24 a
 * dependency added to one manifest selected every test that had ever loaded a module of that package, and two paths
 * `vitest.config.ts` imports, in a landing of 189 files, made every test look equally close to the change.
 */

const root = '/checkout'
const lock = (dependencies: Readonly<Record<string, string>>) =>
  [
    "lockfileVersion: '9.0'",
    '',
    'importers:',
    '',
    '  .: {}',
    '',
    '  plugins/p:',
    '    dependencies:',
    ...Object.entries(dependencies).flatMap(([name, version]) => [`      '${name}':`, `        specifier: ${version}`, `        version: ${version}`]),
    '',
  ].join('\n')
type Exports = string | Readonly<Record<string, string | { readonly node: string }>>
type Declared = { readonly id: string; readonly extends?: ReadonlyArray<string> }
const manifest = (fields: { readonly dependencies: Readonly<Record<string, string>>; readonly exports: Exports; readonly notrecode?: Declared }) =>
  JSON.stringify({ name: '@x/p', type: 'module', notrecode: { id: 'p' }, ...fields })

const base = new Map([
  ['pnpm-lock.yaml', lock({ '@x/had': 'link:../had' })],
  ['plugins/p/package.json', manifest({ dependencies: { '@x/had': 'workspace:*' }, exports: { '.': './src/quiet.ts', './old': './src/old.ts' } })],
  ['plugins/p/src/quiet.ts', `import { had } from '@x/had'\nexport const quiet = had\n`],
  ['plugins/p/src/old.ts', `export const old = 1\n`],
  // Looks for the package before the manifest names it.
  ['plugins/p/src/optional.ts', `export const found = import('@x/new').catch(() => undefined)\n`],
  ['vitest.config.ts', `export default {}\n`],
])
const loads = new Map([
  ['apps/a/test/quiet.test.ts', 'plugins/p/src/quiet.ts'],
  ['apps/a/test/old.test.ts', 'plugins/p/src/old.ts'],
  ['apps/a/test/optional.test.ts', 'plugins/p/src/optional.ts'],
])
const tests = [...loads.keys()]
const modules = [...base.keys(), ...tests]
const record = JSON.stringify({
  projects: {
    unit: {
      modules,
      config: { deps: [modules.indexOf('vitest.config.ts')] },
      files: Object.fromEntries([...loads].map(([file, module]) => [file, { deps: [modules.indexOf(file), modules.indexOf(module)] }])),
    },
  },
})
const trace = JSON.stringify({ version: 1, files: Object.fromEntries(tests.map(file => [file, { read: [], listed: [], probed: [] }])) })

const answerFor = (edits: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const records = yield* TestSelectCore.foldRecords({ cwd: root, texts: [record] })
    const after = (file: string) => edits[file] ?? base.get(file)

    return yield* TestSelectCore.answer({
      root,
      changes: Object.keys(edits).map(path => ({ status: 'M', path })),
      records,
      traces: TestSelectCore.foldTraces({ merged: Option.some(trace), files: [] }),
      universe: Effect.succeed(tests),
      text: file => Effect.succeed(after(file.slice(root.length + 1)) ?? ''),
      after: file => Effect.succeed(Option.fromUndefinedOr(after(file))),
      before: file => Effect.succeed(Option.fromUndefinedOr(base.get(file))),
    })
  }).pipe(Effect.provide(NodeServices.layer))

const filesFor = (edits: Readonly<Record<string, string>>) =>
  Effect.map(answerFor(edits), answer => (answer._tag === 'Selected' ? answer.files : [`Full ${answer.reason}`]))

const exportsOnly = (exports: Exports) => ({ 'plugins/p/package.json': manifest({ dependencies: { '@x/had': 'workspace:*' }, exports }) })

describe('an edit to a package manifest', () => {
  it.effect('an added dependency selects the tests that loaded a module spelling its name, not every loader of the package', () =>
    Effect.gen(function* () {
      const edits = {
        'plugins/p/package.json': manifest({
          dependencies: { '@x/had': 'workspace:*', '@x/new': 'workspace:*' },
          exports: { '.': './src/quiet.ts', './old': './src/old.ts' },
        }),
        'pnpm-lock.yaml': lock({ '@x/had': 'link:../had', '@x/new': 'link:../new' }),
      }
      assert.deepStrictEqual(yield* filesFor(edits), ['apps/a/test/optional.test.ts'])
    }),
  )

  it.effect('a dependency that moved or left still selects every loader of the package', () =>
    Effect.gen(function* () {
      const moved = { 'pnpm-lock.yaml': lock({ '@x/had': 'link:../other', '@x/new': 'link:../new' }) }
      assert.sameMembers([...(yield* filesFor(moved))], tests)
      assert.sameMembers([...(yield* filesFor({ 'pnpm-lock.yaml': lock({ '@x/new': 'link:../new' }) }))], tests)
    }),
  )

  it.effect('an export that left selects the tests that loaded the file it pointed at', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* filesFor(exportsOnly({ '.': './src/quiet.ts' })), ['apps/a/test/old.test.ts'])
      assert.deepStrictEqual(yield* filesFor(exportsOnly({ '.': './src/quiet.ts', './old': './src/optional.ts' })), ['apps/a/test/old.test.ts'])
    }),
  )

  it.effect('an export map no single file answers for still selects every loader of the package', () =>
    Effect.gen(function* () {
      const conditions = { '.': './src/quiet.ts', './old': { node: './src/old.ts' } }
      const from = yield* filesFor(exportsOnly('./src/quiet.ts'))
      assert.sameMembers([...from], tests, 'the map became one path')
      assert.deepStrictEqual(yield* filesFor(exportsOnly(conditions)), ['apps/a/test/old.test.ts'], 'the file it pointed at is still known')
    }),
  )

  // One path more in `extends` of the agent loop's manifest put 191 files that merely load the agent loop on a gate's
  // left-out list (2026-12-25): the list says what other plugins may import, and only the import checks read it.
  it.effect('a path other plugins may import moves nothing, any other plugin declaration still selects every loader', () =>
    Effect.gen(function* () {
      const declares = (notrecode: Declared) => ({
        'plugins/p/package.json': manifest({
          dependencies: { '@x/had': 'workspace:*' },
          exports: { '.': './src/quiet.ts', './old': './src/old.ts' },
          notrecode,
        }),
      })
      assert.deepStrictEqual(yield* filesFor(declares({ id: 'p', extends: ['./old'] })), [])
      const exported = manifest({ dependencies: { '@x/had': 'workspace:*' }, exports: { '.': './src/quiet.ts' }, notrecode: { id: 'p', extends: ['./old'] } })
      assert.deepStrictEqual(yield* filesFor({ 'plugins/p/package.json': exported }), ['apps/a/test/old.test.ts'], 'an export left beside it')
      assert.sameMembers([...(yield* filesFor(declares({ id: 'q', extends: ['./old'] })))], tests, 'the id moved too')
    }),
  )
})

describe('a toolchain edit beside other files', () => {
  it.effect('refuses the selection and names the tests the other files reach', () =>
    Effect.gen(function* () {
      const answer = yield* answerFor({ 'vitest.config.ts': 'export default { test: {} }\n', 'plugins/p/src/old.ts': 'export const old = 2\n' })
      assert.deepStrictEqual(answer._tag === 'Full' ? [answer.reason, answer.paths] : answer.files, ['toolchain', ['vitest.config.ts']])
      const why = answer.why ?? {}
      assert.deepStrictEqual(why['apps/a/test/old.test.ts'], ['imports plugins/p/src/old.ts'])
      assert.isUndefined(why['apps/a/test/quiet.test.ts'])
    }),
  )
})
