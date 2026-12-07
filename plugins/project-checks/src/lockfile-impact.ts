/**
 * What a `pnpm-lock.yaml` edit can reach, read from the lockfile itself rather than refused whole: the packages whose
 * resolution or dependencies changed, every package that depends on one of them, and the workspace importers whose own
 * entries changed or who resolve to one of those packages. `test-select` runs those importers' test files and the unit
 * files that loaded their modules; only a change that reaches the toolchain (Vitest, Vite, TypeScript, pnpm itself, the
 * lockfile's settings, overrides or patches) still runs the whole project.
 *
 * pnpm writes its lockfile deterministically (lockfile v9: two-space indents, one key per line, `importers`, `packages`
 * and `snapshots` sections), so this reads it by line instead of pulling a YAML parser into the selector: every entry is
 * its key line and the indented lines under it, and an entry whose text moved is a changed entry.
 */

/** The packages that decide how every test file is collected, transformed or typed: a change that reaches one runs all. */
const toolchainNames = (name: string) =>
  name === 'vitest' ||
  name.startsWith('@vitest/') ||
  name === 'vite' ||
  name === 'typescript' ||
  name.startsWith('@typescript/native-preview') ||
  name === 'tsrs' ||
  name === 'pnpm'

type LockfileReach =
  | { readonly _tag: 'Toolchain'; readonly why: string }
  | { readonly _tag: 'Importers'; readonly importers: ReadonlyArray<string>; readonly packages: ReadonlyArray<string> }

type Section = ReadonlyMap<string, string>
interface Lockfile {
  readonly preamble: string
  readonly sections: ReadonlyMap<string, Section>
  readonly other: ReadonlyMap<string, string>
}

const unquote = (key: string) => key.replace(/^'(.*)'$/u, '$1').replace(/^"(.*)"$/u, '$1')

/** `@scope/name@1.2.3(peer@4)` → `@scope/name`. */
const packageName = (key: string): string => {
  const at = key.indexOf('@', key.startsWith('@') ? 1 : 0)
  return at === -1 ? key : key.slice(0, at)
}

/** The documents but the last (pnpm's own `packageManagerDependencies`), then the last one's sections by entry. */
const read = (text: string): Lockfile => {
  const documents = text.split(/^---$/mu)
  const main = documents.at(-1) ?? ''
  const sections = new Map<string, Map<string, string>>()
  const other = new Map<string, string>()
  let section = ''
  let entry = ''
  for (const line of main.split('\n')) {
    if (line.trim() === '') continue
    const top = /^([A-Za-z][\w-]*):(.*)$/u.exec(line)
    if (top !== null) {
      section = top[1] ?? ''
      entry = ''
      other.set(section, top[2] ?? '')
      continue
    }
    const keyed = /^ {2}(\S.*?):(?: (.*))?$/u.exec(line)
    const holder = sections.get(section) ?? new Map<string, string>()
    sections.set(section, holder)
    if (keyed !== null) {
      entry = unquote(keyed[1] ?? '')
      holder.set(entry, keyed[2] ?? '')
      continue
    }
    holder.set(entry, `${holder.get(entry) ?? ''}\n${line}`)
  }
  for (const name of sections.keys()) other.delete(name)
  return { preamble: documents.slice(0, -1).join('---'), sections, other }
}

const changedKeys = (before: Section | undefined, after: Section | undefined) => {
  const keys = new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])
  return [...keys].filter(key => before?.get(key) !== after?.get(key))
}

/** A snapshot's dependency edges: `name: version` lines under its `dependencies` / `optionalDependencies`. */
const edges = (body: string) => [...body.matchAll(/^ {6}(\S.*?): (\S+)$/gmu)].map(match => `${unquote(match[1] ?? '')}@${unquote(match[2] ?? '')}`)

/** An importer's resolved dependencies: the `version:` under each dependency name, as snapshot keys (links excluded). */
const importerEdges = (body: string) => {
  const keys: Array<string> = []
  let name = ''
  for (const line of body.split('\n')) {
    const dependency = /^ {6}(\S.*?):\s*$/u.exec(line)
    if (dependency !== null) name = unquote(dependency[1] ?? '')
    const version = /^ {8}version: (\S+)$/u.exec(line)
    if (version !== null && !(version[1] ?? '').startsWith('link:')) keys.push(`${name}@${unquote(version[1] ?? '')}`)
  }
  return keys
}

/** The lockfile edit's reach, or the toolchain when it touches what decides every run. */
const impactOf = (input: { readonly before: string; readonly after: string }): LockfileReach => {
  const [before, after] = [read(input.before), read(input.after)]
  if (before.preamble !== after.preamble) return { _tag: 'Toolchain', why: 'pnpm itself (packageManagerDependencies)' }
  for (const key of new Set([...before.other.keys(), ...after.other.keys()]))
    if (before.other.get(key) !== after.other.get(key)) return { _tag: 'Toolchain', why: `the lockfile's ${key}` }
  for (const name of new Set([...before.sections.keys(), ...after.sections.keys()])) {
    if (['importers', 'packages', 'snapshots', 'catalogs'].includes(name)) continue
    if (changedKeys(before.sections.get(name), after.sections.get(name)).length > 0) return { _tag: 'Toolchain', why: `the lockfile's ${name}` }
  }
  const changed = new Set([
    ...changedKeys(before.sections.get('packages'), after.sections.get('packages')),
    ...changedKeys(before.sections.get('snapshots'), after.sections.get('snapshots')),
  ])
  // A package reaches everything that depends on it: walk the snapshot graph backwards, on both sides of the edit.
  const dependents = new Map<string, Set<string>>()
  for (const side of [before, after])
    for (const [key, body] of side.sections.get('snapshots') ?? [])
      for (const edge of edges(body)) dependents.set(edge, (dependents.get(edge) ?? new Set()).add(key))
  const reached = new Set(changed)
  const queue = [...changed]
  for (let next = queue.pop(); next !== undefined; next = queue.pop())
    for (const dependent of dependents.get(next) ?? [])
      if (!reached.has(dependent)) {
        reached.add(dependent)
        queue.push(dependent)
      }
  const toolchain = [...reached].map(packageName).find(toolchainNames)
  if (toolchain !== undefined) return { _tag: 'Toolchain', why: `${toolchain} or a package it depends on` }
  const importers = new Set(changedKeys(before.sections.get('importers'), after.sections.get('importers')))
  for (const side of [before, after])
    for (const [importer, body] of side.sections.get('importers') ?? []) if (importerEdges(body).some(key => reached.has(key))) importers.add(importer)
  return { _tag: 'Importers', importers: [...importers].sort(), packages: [...new Set([...changed].map(packageName))].sort() }
}

/** The importer that owns a repository path: the longest importer directory above it, or the root importer `.`. */
const ownerImporter = (importers: ReadonlyArray<string>, file: string): string =>
  importers.filter(dir => dir !== '.' && (file === dir || file.startsWith(`${dir}/`))).reduce((best, dir) => (dir.length > best.length ? dir : best), '.')

/** Every importer directory the lockfile names, from its `after` side. */
const importersOf = (text: string): ReadonlyArray<string> => [...(read(text).sections.get('importers')?.keys() ?? [])]

/** The lockfile reader `test-select` asks: the edit's reach, the importer owning a path, and the importers it names. */
export class LockfileImpact {
  static readonly of = impactOf
  static readonly owner = ownerImporter
  static readonly importers = importersOf
  static readonly packageName = packageName
  static readonly toolchain = toolchainNames
}
