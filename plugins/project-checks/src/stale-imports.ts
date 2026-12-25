import { Effect } from 'effect'
import { Related } from './related.ts'

/**
 * What a test file loads by its sources today and its recorded row does not say. A gate adds a row only for a file the
 * test map lacks, so a file that imports one more module after it was recorded keeps its old row, and a change of that
 * module would not select it (2026-12-25, landing 3947: `plugins/disk/test/scenes.test.ts`).
 *
 * It only adds, and only what leads to a changed module by written imports that run at load: the test file's own, then
 * those of every module its row or this names. An `import()` counts in the test file alone: elsewhere it is a table of
 * things most readers never load, and a row without them is right.
 */

const statement = /^(?:import|export)\s+(?!type\b)([^'"`;]*?)\s*\bfrom\s*['"]([^'"\n]+)['"]/gmu
const bare = /^import\s*['"]([^'"\n]+)['"]/gmu
const lazy = /\bimport\(\s*['"]([^'"\n]+)['"]/gu
const named = /^\{([^}]*)\}$/u

/** `{ type A, type B }` loads nothing. */
const onlyTypes = (clause: string) => {
  const names = named
    .exec(clause.trim())?.[1]
    ?.split(',')
    .filter(name => name.trim() !== '')
  return names !== undefined && names.length > 0 && names.every(name => /^\s*type\s/u.test(name))
}

const sourcesOf = (text: string, own: boolean) => [
  ...[...text.matchAll(statement)].flatMap(([, clause = '', source = '']) => (onlyTypes(clause) ? [] : [source])),
  ...[...text.matchAll(bare)].map(([, source = '']) => source),
  ...(own ? [...text.matchAll(lazy)].map(([, source = '']) => source) : []),
]

const code = /\.(?:ts|tsx|mts|js|mjs)$/u

/** The folders that may hold a package's manifest: up to three deep (`plugins/x/test`). */
const foldersOf = (file: string) => {
  const parts = file.split('/').slice(0, 3)
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
}

/** Per test file, the modules to add to its row: only files that lack one are named. All paths are checkout-relative. */
const missing = Effect.fn('test-select stale imports')(function* <R>(input: {
  /** Per recorded test file, the checkout modules its row names. */
  readonly rows: ReadonlyMap<string, ReadonlySet<string>>
  readonly changed: ReadonlyArray<string>
  readonly packages: ReadonlyArray<string>
  readonly text: (file: string) => Effect.Effect<string, never, R>
}) {
  const none: ReadonlyMap<string, ReadonlySet<string>> = new Map()
  const changed = input.changed.filter(path => code.test(path))
  if (changed.length === 0) return none
  const known = new Set([...input.rows].flatMap(([file, modules]) => [file, ...modules]).filter(path => code.test(path)))
  const folders = new Set([...input.packages, ...[...known].flatMap(foldersOf)].filter(folder => !code.test(folder)))
  const workspaces = new Map(
    (yield* Effect.forEach(folders, folder => Effect.map(input.text(`${folder}/package.json`), text => Related.workspaceOf(folder, text)), {
      concurrency: 32,
    })).flat(),
  )
  const resolve = Related.resolver(workspaces)
  const importers = new Map<string, Set<string>>()
  const asked = new Set<string>()
  let wave = [...known]
  while (wave.length > 0) {
    for (const file of wave) asked.add(file)
    const texts = yield* Effect.forEach(wave, file => Effect.map(input.text(file), text => [file, text] as const), { concurrency: 64 })
    const next = new Set<string>()
    for (const [file, text] of texts)
      for (const source of new Set(sourcesOf(text, input.rows.has(file)))) {
        const target = resolve(file, source)
        if (target._tag !== 'Path' || !code.test(target.path)) continue
        const from = importers.get(target.path) ?? new Set<string>()
        from.add(file)
        importers.set(target.path, from)
        if (!asked.has(target.path)) next.add(target.path)
      }
    wave = [...next]
  }
  // Every module a changed one is reached from; only imports between these can add to a row.
  const leading = new Set(changed)
  for (const path of leading) for (const importer of importers.get(path) ?? []) leading.add(importer)
  const imports = new Map<string, Array<string>>()
  for (const target of leading)
    for (const importer of importers.get(target) ?? []) {
      const targets = imports.get(importer) ?? []
      targets.push(target)
      imports.set(importer, targets)
    }
  const starts = [...imports.keys()]

  return new Map(
    [...input.rows].flatMap(([file, modules]) => {
      const added = new Set<string>()
      const from = new Set(starts.filter(path => path === file || modules.has(path)))
      for (const path of from)
        for (const target of imports.get(path) ?? []) {
          if (target === file || modules.has(target)) continue
          added.add(target)
          from.add(target)
        }
      return added.size === 0 ? [] : [[file, added] as const]
    }),
  )
})

export class StaleImports {
  static readonly missing = missing
}
