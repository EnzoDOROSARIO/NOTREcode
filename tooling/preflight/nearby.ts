import { Effect } from 'effect'

/**
 * The unit files the small check before the queue runs: the ones the change touches, then the ones beside what it touches,
 * ten at most. It reads names and import lines only, so it needs no recorded test map and answers the same on every host.
 * It is a first look, never a verdict: the landing gate runs its whole selection whatever these say.
 */

const mostFiles = 10

const testName = /\.test\.[cm]?tsx?$/u
const isUnit = (file: string) => file.endsWith('.test.ts') && !file.endsWith('.system.test.ts') && !file.startsWith('verification/acceptance/')

/** `plugins/x/src/a.ts` → `plugins/x`: the folder whose tests stand beside it. */
const packageOf = (file: string) => file.split('/').slice(0, 2).join('/')

/** `plugins/x/src/a.ts` → `a`, for a code file that is no test. An `index` names every folder's, so it names nothing. */
const moduleOf = (file: string) => {
  if (testName.test(file) || file.endsWith('.d.ts')) return undefined
  const stem = /([^/]+)\.[cm]?[jt]sx?$/u.exec(file)?.[1]
  return stem === 'index' ? undefined : stem
}

/** `…/host.sh` and `…/host.ts` → `host`: a test named after a file that is no module is beside it too. */
const stemOf = (file: string) => (file.split('/').at(-1) ?? file).replace(/\..*$/u, '')

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)

/** Which of these modules a test's text imports by path. */
const importsOf = (text: string, modules: ReadonlySet<string>) => {
  if (modules.size === 0) return 0
  const names = [...modules].map(escaped).join('|')
  const found = text.matchAll(new RegExp(String.raw`(?:from|import)\s*\(?\s*['"][^'"]*/(${names})(?:\.[a-z]+)?['"]`, 'gu'))
  return new Set([...found].map(match => match[1])).size
}

interface Nearby {
  readonly run: ReadonlyArray<string>
  /** Touched and beside it, but past the ten, or a touched system or acceptance test: named, never dropped without a word. */
  readonly left: ReadonlyArray<string>
}

/**
 * `tracked` is every file of the tree and `text` reads one. Order: touched unit files, then a test named after a changed
 * file of its package, then the tests of that package that import a changed module, the most imports first; then by path.
 */
const nearby = Effect.fn('preflight nearby tests')(function* <E, R>(input: {
  readonly changed: ReadonlyArray<string>
  readonly deleted: ReadonlyArray<string>
  readonly tracked: ReadonlyArray<string>
  readonly text: (file: string) => Effect.Effect<string, E, R>
}) {
  const deleted = new Set(input.deleted)
  const touched = new Set(input.changed.filter(file => testName.test(file) && !deleted.has(file)))
  const packages = Map.groupBy(
    input.changed.filter(file => !testName.test(file)),
    packageOf,
  )
  const candidates = input.tracked.filter(file => isUnit(file) && !touched.has(file) && packages.has(packageOf(file)))
  const ranked = yield* Effect.forEach(
    candidates,
    file =>
      Effect.gen(function* () {
        const changed = packages.get(packageOf(file)) ?? []
        if (changed.some(each => stemOf(each) === stemOf(file))) return { file, near: Number.POSITIVE_INFINITY }
        const modules = new Set(changed.flatMap(each => moduleOf(each) ?? []))

        return { file, near: modules.size === 0 ? 0 : importsOf(yield* input.text(file), modules) }
      }),
    { concurrency: 16 },
  )
  const beside = ranked
    .filter(each => each.near > 0)
    .sort((left, right) => (left.near === right.near ? (left.file < right.file ? -1 : 1) : left.near > right.near ? -1 : 1))
    .map(each => each.file)
  const wanted = [...[...touched].filter(isUnit).sort(), ...beside]

  return { run: wanted.slice(0, mostFiles), left: [...[...touched].filter(file => !isUnit(file)).sort(), ...wanted.slice(mostFiles)] } satisfies Nearby
})

export const NearbyTests = { mostFiles, of: nearby }
