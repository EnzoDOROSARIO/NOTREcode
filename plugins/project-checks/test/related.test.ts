import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Record } from 'effect'
import type { Selection } from '../src/contracts.ts'
import { Related } from '../src/related.ts'

/**
 * Which files a change reaches by name (`test:select --related`), on a small checkout: a library behind a barrel, a
 * runtime that boots all of it, and one test file per way of using it. The record alone selects every file that loaded the
 * changed module.
 */

const lib = 'packages/lib/src'
const files = {
  'packages/lib/package.json': JSON.stringify({ name: '@notrecode/lib', exports: { '.': './src/index.ts', './*': './src/*.ts' } }),
  [`${lib}/index.ts`]: `export { add, remove } from './list.ts'\nexport * from './names.ts'\n`,
  [`${lib}/list.ts`]: `import { word } from './names.ts'\nconst separator = ', '\nexport const add = (list: string[], item: string) => [...list, word(item)].join(separator)\nexport const remove = (list: string[]) => list.slice(1)\nexport const size = Object.freeze({ max: 10 })\n`,
  [`${lib}/names.ts`]: `export const word = (text: string) => text.trim()\nexport const unused = () => 1\n`,
  [`${lib}/register.ts`]: `const known: string[] = []\nknown.push('list')\n`,
  [`${lib}/lazy.ts`]: `export const late = () => 'late'\n`,
  [`${lib}/boot.ts`]: `import * as lib from '@notrecode/lib'\nimport './register.ts'\nexport const boot = () => lib\nexport const version = 1\n`,
  'packages/lib/test/add.test.ts': `import { add } from '@notrecode/lib'\nadd([], 'a')\n`,
  'packages/lib/test/remove.test.ts': `import { remove } from '../src/list.ts'\nremove([])\n`,
  'packages/lib/test/boot.test.ts': `import { boot } from '../src/boot.ts'\nboot()\n`,
  'packages/lib/test/version.test.ts': `import { version } from '../src/boot.ts'\nif (version !== 1) throw new Error()\n`,
  'packages/lib/test/computed.test.ts': `const name = 'lazy'\nawait import(\`../src/\${name}.ts\`)\n`,
} as const

const tests = Object.keys(files)
  .filter(file => file.endsWith('.test.ts'))
  .toSorted()
const library = [`${lib}/index.ts`, `${lib}/list.ts`, `${lib}/names.ts`]
const runtime = [...library, `${lib}/boot.ts`, `${lib}/register.ts`]
/** What each test file loaded when it was recorded. */
const recorded = new Map<string, ReadonlyArray<string>>(
  Object.entries({
    add: library,
    remove: [`${lib}/list.ts`, `${lib}/names.ts`],
    boot: runtime,
    version: runtime,
    computed: [`${lib}/lazy.ts`],
  }),
)
const short = (file: string) => file.replace('packages/lib/test/', '').replace('.test.ts', '')

/** What the filter answers when `edits` turn the checkout above into the one on disk: short names. */
const answered = Effect.fn('answered')(function* (
  edits: Readonly<Record<string, string>>,
  options: {
    readonly why?: Readonly<Record<string, ReadonlyArray<string>>>
    readonly bounded?: boolean
    /** A base text other than the checkout above. */
    readonly before?: Readonly<Record<string, string>>
    readonly loaded?: Readonly<Record<string, ReadonlyArray<string>>>
  } = {},
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'related-' })
  for (const [file, text] of Object.entries({ ...files, ...edits })) {
    yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
    yield* fs.writeFileString(path.join(root, file), text)
  }
  const loaded = new Map(tests.map(file => [file, [...(recorded.get(short(file)) ?? []), ...(options.loaded?.[short(file)] ?? [])]]))
  const selected = tests.filter(file => loaded.get(file)?.some(module => module in edits))
  const selection: Extract<Selection, { _tag: 'Selected' }> = {
    _tag: 'Selected',
    files: selected,
    recorded: selected.length,
    unrecorded: [],
    why: Object.fromEntries(
      selected.map(file => [
        file,
        options.why?.[short(file)] ?? Object.keys(edits).flatMap(module => (loaded.get(file)?.includes(module) ? [`imports ${module}`] : [])),
      ]),
    ),
    ...(options.bounded ? { bounded: { reason: 'added' as const, paths: [] } } : {}),
  }
  const answer = yield* Related.withoutUnrelated({
    root,
    selection,
    loaded,
    before: file => Effect.succeed(Option.fromUndefinedOr(Object.entries({ ...files, ...options.before }).find(([name]) => name === file)?.[1])),
    // `version` is the cheapest file, so it is the one kept to load a module whose load-time code moved.
    secondsOf: file => (file.includes('version') ? 1 : 2),
  })
  const out = answer.unrelated?.files ?? []
  assert.deepStrictEqual([...answer.files, ...out].toSorted(), selected, 'a file is either run or named as not related')
  assert.strictEqual(answer.recorded, answer.files.length)

  return {
    out: out.map(short),
    far: (answer.far ?? []).map(short),
    close: Record.mapKeys(answer.close ?? {}, short),
  }
})

/** The test files left out. */
const leftOut = (...input: Parameters<typeof answered>) => Effect.map(answered(...input), answer => answer.out)

const edit = (file: keyof typeof files, from: string, to: string) => {
  assert.include(files[file], from)
  return { [file]: files[file].replace(from, to) }
}

describe('the files a change reaches by name', () => {
  it.effect('leaves out the files that load the changed module and read another name of it', () =>
    Effect.gen(function* () {
      // `boot` hands the whole library on, so it reads every name; `version` sits beside it in the same module.
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)')), ['add', 'version'])
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/list.ts`, 'word(item)', 'item')), ['remove', 'version'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('answers the same with and without a collector (`node --expose-gc`)', () =>
    Effect.gen(function* () {
      const held = globalThis.gc
      yield* Effect.addFinalizer(() => Effect.sync(() => void (globalThis.gc = held)))
      let collections = 0
      // `node:v8`'s collector is typed for its options and an optional promise; this one only counts.
      const counting: NodeJS.GCFunction = () => {
        collections += 1
        return Promise.resolve()
      }
      const change = edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)')
      globalThis.gc = undefined
      assert.deepStrictEqual(yield* leftOut(change), ['add', 'version'])
      globalThis.gc = counting
      assert.deepStrictEqual(yield* leftOut(change), ['add', 'version'])
      assert.isAbove(collections, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('follows a name through a private constant, another module and a barrel', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/list.ts`, `', '`, `'; '`)), ['remove', 'version'])
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/names.ts`, 'text.trim()', 'text')), ['remove', 'version'])
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/names.ts`, '=> 1', '=> 2')), ['add', 'remove', 'version'], '`boot` hands it on')
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/index.ts`, 'add, remove', 'remove as add, remove')), ['version'], '`remove` loads no barrel')
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/list.ts`, `import { word } from`, `import { unused as word } from`)), ['remove', 'version'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('follows a name through two barrels that re-export each other', () =>
    Effect.gen(function* () {
      const barrels = {
        [`${lib}/names.ts`]: `export * from './back.ts'\nexport * from './words.ts'\n`,
        [`${lib}/back.ts`]: `export * from './names.ts'\n`,
        // Reads the name through the first barrel, then through the second.
        'packages/lib/test/add.test.ts': `import { word } from '../src/names.ts'\nword('')\n`,
        'packages/lib/test/computed.test.ts': `import { word } from '../src/back.ts'\nword('')\n`,
        [`${lib}/words.ts`]: `export const word = (text: string) => text\nexport const other = 2\n`,
      }
      const loaded = { add: [`${lib}/words.ts`], computed: [`${lib}/words.ts`], version: [`${lib}/words.ts`] }
      const why = Object.fromEntries(tests.map(file => [short(file), [`imports ${lib}/words.ts`]]))
      const before = { [`${lib}/words.ts`]: `export const word = (text: string) => text.trim()\nexport const other = 2\n` }
      assert.deepStrictEqual(yield* leftOut(barrels, { loaded, why, before }), ['remove', 'version'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('follows a dynamic import and a default export read by its own name', () =>
    Effect.gen(function* () {
      const checkout = {
        [`${lib}/late.ts`]: `export default function late() { return 'é😀' }\nexport const twice = () => late() + late()\nexport const never = 0\n`,
        'packages/lib/test/add.test.ts': `const smile = 'é😀'\nconst { never } = await import('../src/late.ts')\n`,
        'packages/lib/test/remove.test.ts': `import { twice } from '../src/late.ts'\ntwice()\n`,
        'packages/lib/test/version.test.ts': `import { never } from '../src/late.ts'\nif (never) throw new Error()\n`,
      }
      const loaded = { add: [`${lib}/late.ts`], remove: [`${lib}/late.ts`], version: [`${lib}/late.ts`] }
      const why = Object.fromEntries(tests.map(file => [short(file), [`imports ${lib}/late.ts`]]))
      const before = { [`${lib}/late.ts`]: checkout[`${lib}/late.ts`]?.replace('é', 'e') ?? '' }
      assert.deepStrictEqual(yield* leftOut(checkout, { loaded, why, before }), ['version'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps the cheapest loader of a module whose load-time code moved, even when nothing reads the name', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/list.ts`, 'max: 10', 'max: 11')), ['add', 'boot', 'remove'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('leaves out nothing for a change no name can carry', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/register.ts`, `push('list')`, `push('lists')`)), [], 'a statement that runs at load')
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/list.ts`, 'export const remove', 'export const remove =')), [], 'a module that does not parse')
      assert.deepStrictEqual(
        yield* leftOut({ [`${lib}/new.ts`]: 'export const a = 1' }, { loaded: Object.fromEntries(tests.map(file => [short(file), [`${lib}/new.ts`]])) }),
        [],
        'a module the base did not have',
      )
      assert.deepStrictEqual(
        yield* leftOut({ [`${lib}/data.json`]: '{}' }, { loaded: Object.fromEntries(tests.map(file => [short(file), [`${lib}/data.json`]])) }),
        [],
        'a file that is not a module',
      )
      assert.deepStrictEqual(
        yield* leftOut(edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)'), { bounded: true }),
        [],
        'a selection the record could not carry',
      )
      const sample = yield* answered(edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)'), { bounded: true })
      assert.includeMembers(sample.far, ['add', 'version'], 'what no name reaches stays, and runs last')
      assert.notInclude(sample.far, 'remove')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps a file that loaded the changed module through a path its imports do not show', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/lazy.ts`, `'late'`, `'later'`)), [])
      const loaded = { add: [`${lib}/lazy.ts`] }
      assert.deepStrictEqual(yield* leftOut(edit(`${lib}/lazy.ts`, `'late'`, `'later'`), { loaded }), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  /** The runner loads `tools/setup.ts` before every test file, so the record names what it imports for each of them. */
  const besideSetup = (setup: string) => ({
    ...edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)'),
    [`${lib}/boot.ts`]: `export const version = 1\n`,
    'vitest.config.ts': `export default { test: { setupFiles: ['./tools/setup.ts'] } }\n`,
    'tools/setup.ts': setup,
    [`${lib}/seam.ts`]: `export const seam: { open?: () => unknown } = { open: undefined }\nexport const other = 1\n`,
    'packages/lib/test/add.test.ts': `import { late } from '../src/lazy.ts'\nlate()\n`,
    'packages/lib/test/boot.test.ts': `import { seam } from '../src/seam.ts'\nseam.open?.()\n`,
    'packages/lib/test/version.test.ts': `import { other } from '../src/seam.ts'\nother.toFixed()\n`,
  })
  const setupLoaded = ['tools/setup.ts', `${lib}/seam.ts`, `${lib}/list.ts`, `${lib}/names.ts`]
  const besideOptions = {
    why: Object.fromEntries(tests.map(file => [short(file), [`imports ${lib}/list.ts`]])),
    loaded: Object.fromEntries(tests.map(file => [short(file), setupLoaded])),
  }

  it.effect('leaves out a file that loaded the changed module only because the runner sets up every file with it', () =>
    Effect.gen(function* () {
      const answer = yield* leftOut(besideSetup(`import { size } from '../packages/lib/src/list.ts'\nexport const largest = () => size\n`), besideOptions)
      // `remove` calls what moved; `computed` may have loaded it itself, by a name no import shows.
      assert.deepStrictEqual(answer, ['add', 'boot', 'version'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('follows a function the setup hands to another module to those who read it there', () =>
    Effect.gen(function* () {
      const handed = `import { seam } from '../packages/lib/src/seam.ts'\nseam.open = async () => (await import('../packages/lib/src/list.ts')).remove([])\n`
      assert.deepStrictEqual(yield* leftOut(besideSetup(handed), besideOptions), ['add', 'version'], '`boot` opens the seam')
      // Called at load, or handed to something nothing here can name: every file that loads the setup may observe it.
      const [called, unnamed] = [handed.replace('async () => (', '('), handed.replace('seam.open', 'globalThis.open')]
      assert.deepStrictEqual(yield* leftOut(besideSetup(called), besideOptions), [])
      assert.deepStrictEqual(yield* leftOut(besideSetup(unnamed), besideOptions), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names the files only a computed import connects to the change, and no file it left out', () =>
    Effect.gen(function* () {
      const loaded = { add: [`${lib}/lazy.ts`], remove: [`${lib}/lazy.ts`] }
      const written = { 'packages/lib/test/remove.test.ts': `import { late } from '../src/lazy.ts'\nlate()\n` }
      const moved = edit(`${lib}/lazy.ts`, `'late'`, `'later'`)
      assert.deepStrictEqual(yield* answered({ ...moved, ...written }, { loaded, why: { remove: [`imports ${lib}/lazy.ts`] } }), {
        out: [],
        far: ['add', 'computed'],
        close: { remove: 1 },
      })
      assert.deepStrictEqual((yield* answered(edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)'))).far, [])
      // An import nothing here explains may be the link, so `computed` is unknown, not far.
      const unexplained = edit('packages/lib/test/computed.test.ts', `const name`, `import '@notrecode/gone'\nconst name`)
      assert.deepStrictEqual((yield* answered({ ...unexplained, ...edit(`${lib}/lazy.ts`, "'late'", "'later'") })).far, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names the files one or two written imports from the change, and how many', () =>
    Effect.gen(function* () {
      const chain = {
        'packages/lib/src/one.ts': `import { late } from './lazy.ts'\nexport const one = () => late()\n`,
        'packages/lib/src/two.ts': `import { one } from './one.ts'\nexport const two = () => one()\n`,
        'packages/lib/test/add.test.ts': `import { one } from '../src/one.ts'\none()\n`,
        'packages/lib/test/remove.test.ts': `import { two } from '../src/two.ts'\ntwo()\n`,
      }
      const why = { add: [`imports ${lib}/lazy.ts`], remove: [`imports ${lib}/lazy.ts`] }
      const loaded = { add: [`${lib}/lazy.ts`, `${lib}/one.ts`], remove: [`${lib}/lazy.ts`, `${lib}/one.ts`, `${lib}/two.ts`] }
      const answer = yield* answered({ ...edit(`${lib}/lazy.ts`, `'late'`, `'later'`), ...chain }, { loaded, why })
      assert.strictEqual(answer.close['add'], 2)
      assert.notProperty(answer.close, 'remove')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names a file that calls an operation the change joins, also when only a computed import loads the change', () =>
    Effect.gen(function* () {
      const loaded = { add: [`${lib}/lazy.ts`], remove: [`${lib}/lazy.ts`] }
      const why = { add: [`imports ${lib}/lazy.ts`, 'joins lib.list'], remove: [`imports ${lib}/lazy.ts`] }
      const answer = yield* answered(edit(`${lib}/lazy.ts`, `'late'`, `'later'`), { loaded, why })
      assert.strictEqual(answer.close['add'], 3)
      assert.notInclude([...answer.out, ...answer.far], 'add')
      assert.notProperty(answer.close, 'remove')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names a file that runs a changed program, which no import shows, and none that only spells its name', () =>
    Effect.gen(function* () {
      const loaded = { add: [`${lib}/lazy.ts`], remove: [`${lib}/lazy.ts`] }
      const why = { add: ['marks tools/list.sh', 'runs tools/list.sh'], remove: ['marks tools/list.sh'] }
      const answer = yield* answered(edit(`${lib}/lazy.ts`, `'late'`, `'later'`), { loaded, why })
      assert.strictEqual(answer.close['add'], 2)
      assert.notInclude([...answer.out, ...answer.far], 'add')
      assert.notProperty(answer.close, 'remove')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names a file beside the change that something else selected too, and leaves none of those out', () =>
    Effect.gen(function* () {
      const moved = edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)')
      const why = { remove: [`imports ${lib}/list.ts`, 'package-consumer'], add: [`imports ${lib}/list.ts`, `traced ${lib}/list.ts`] }
      for (const bounded of [false, true]) {
        const answer = yield* answered(moved, { why, bounded })
        assert.strictEqual(answer.close['remove'], 1)
        // `add` runs for the path it reads; the name that moved is not one it takes, so it is not beside the change.
        assert.notProperty(answer.close, 'add')
        assert.notInclude([...answer.out, ...(bounded ? [] : answer.far)], 'add')
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps a file that imports a workspace package nothing here explains', () =>
    Effect.gen(function* () {
      const moved = edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)')
      assert.deepStrictEqual(
        yield* leftOut({ ...moved, 'packages/lib/test/add.test.ts': `import { add } from '@notrecode/lib'\nimport '@notrecode/elsewhere'\n` }),
        ['version'],
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('only judges files an import selected', () =>
    Effect.gen(function* () {
      const moved = edit(`${lib}/list.ts`, 'list.slice(1)', 'list.slice(2)')
      const why = { add: [`imports ${lib}/list.ts`, `traced ${lib}/list.ts`], version: ['fallback x'] }
      assert.deepStrictEqual(yield* leftOut(moved, { why }), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
