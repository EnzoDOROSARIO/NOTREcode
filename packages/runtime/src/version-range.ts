type Version = readonly [major: number, minor: number, patch: number, pre: string]

type ComparatorOp = '=' | '>=' | '>' | '<' | '<='
type Comparator = { readonly op: ComparatorOp; readonly v: Version }
type PartialVersion = {
  readonly major: number | undefined
  readonly minor: number | undefined
  readonly patch: number | undefined
  readonly pre: string | undefined
}
type RangeOp = '' | '=' | '^' | '~' | '>' | '>=' | '<' | '<='

const versionPattern = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
const partialPattern = /^(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/
const tokenPattern = /^(<=|>=|<|>|=|~|\^)?(.*)$/

const parseVersion = (text: string): Version | undefined => {
  const match = versionPattern.exec(text)
  if (match === null) return undefined
  const major = match[1]
  const minor = match[2]
  const patch = match[3]
  if (major === undefined || minor === undefined || patch === undefined) return undefined
  return [Number(major), Number(minor), Number(patch), match[4] ?? '']
}

const numericPart = (text: string | undefined): number | undefined =>
  text === undefined || text === 'x' || text === 'X' || text === '*' ? undefined : Number(text)

const parsePartial = (text: string): PartialVersion | undefined => {
  const match = partialPattern.exec(text)
  if (match === null) return undefined
  return { major: numericPart(match[1]), minor: numericPart(match[2]), patch: numericPart(match[3]), pre: match[4] }
}

/** Releases sort above every prerelease of the same numbers; prereleases compare as strings (documented simplification). */
const compare = (a: Version, b: Version): number => {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1
  if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1
  if (a[3] === b[3]) return 0
  if (a[3] === '') return 1
  if (b[3] === '') return -1
  return a[3] < b[3] ? -1 : 1
}

const lower = (partial: PartialVersion, pre: string | undefined): Version => [partial.major ?? 0, partial.minor ?? 0, partial.patch ?? 0, pre ?? '']

/** The exclusive upper bound of `1`, `1.2` or `1.2.3`: the next release, below which its prereleases also sort. */
const bump = (partial: PartialVersion): Version => {
  if (partial.minor === undefined) return [(partial.major ?? 0) + 1, 0, 0, '0']
  if (partial.patch === undefined) return [partial.major ?? 0, partial.minor + 1, 0, '0']
  return [partial.major ?? 0, partial.minor, partial.patch + 1, '0']
}

const isFull = (partial: PartialVersion): boolean => partial.patch !== undefined

/**
 * The version a partial `<` comparator excludes: the same numbers, omitted parts filled with 0, marked `-0`, the
 * lowest prerelease. npm's partial-comparator rule, already used by `bump` and `caretUpper`: the beta of the
 * excluded release sorts above the bound instead of inside it.
 */
const excluded = (partial: PartialVersion): Version => lower(partial, '0')

/** `^`: the same major for `1+x`, the same minor for `0.m+`, the same patch for `0.0.p`. */
const caretUpper = (partial: PartialVersion): Version => {
  const major = partial.major ?? 0
  if (major > 0 || partial.minor === undefined) return [major + 1, 0, 0, '0']
  if (partial.minor > 0 || partial.patch === undefined) return [0, partial.minor + 1, 0, '0']
  return [0, 0, partial.patch + 1, '0']
}

const desugar = (op: RangeOp, partial: PartialVersion): ReadonlyArray<Comparator> | undefined => {
  if (partial.major === undefined) return []
  if (op === '' || op === '=') {
    if (isFull(partial)) return [{ op: '=', v: lower(partial, partial.pre) }]
    return [
      { op: '>=', v: lower(partial, partial.pre) },
      { op: '<', v: bump(partial) },
    ]
  }
  if (op === '^')
    return [
      { op: '>=', v: lower(partial, partial.pre) },
      { op: '<', v: caretUpper(partial) },
    ]
  if (op === '~')
    return [
      { op: '>=', v: lower(partial, partial.pre) },
      { op: '<', v: partial.minor === undefined ? [(partial.major ?? 0) + 1, 0, 0, '0'] : [partial.major ?? 0, partial.minor + 1, 0, '0'] },
    ]
  if (op === '>') return [{ op: isFull(partial) ? '>' : '>=', v: isFull(partial) ? lower(partial, partial.pre) : bump(partial) }]
  if (op === '>=') return [{ op: '>=', v: lower(partial, partial.pre) }]
  if (op === '<') return [{ op: '<', v: isFull(partial) ? lower(partial, partial.pre) : excluded(partial) }]
  return [{ op: isFull(partial) ? '<=' : '<', v: isFull(partial) ? lower(partial, partial.pre) : bump(partial) }]
}

const rangeOp = (text: string): RangeOp => {
  if (text === '=') return '='
  if (text === '^') return '^'
  if (text === '~') return '~'
  if (text === '>') return '>'
  if (text === '>=') return '>='
  if (text === '<') return '<'
  if (text === '<=') return '<='
  return ''
}

const parseSet = (token: string): ReadonlyArray<Comparator> | undefined => {
  const match = tokenPattern.exec(token)
  if (match === null) return undefined
  const partial = parsePartial(match[2] ?? '')
  if (partial === undefined) return undefined
  return desugar(rangeOp(match[1] ?? ''), partial)
}

const parseRange = (text: string): ReadonlyArray<ReadonlyArray<Comparator>> | undefined => {
  const normalized = text.replace(/([<>=~^]+)\s+/g, '$1')
  const sets = normalized.split('||')
  const parsed: Array<ReadonlyArray<Comparator>> = []
  for (const set of sets) {
    const comparators: Array<Comparator> = []
    for (const token of set.split(/\s+/).filter(each => each !== '')) {
      const desugared = parseSet(token)
      if (desugared === undefined) return undefined
      comparators.push(...desugared)
    }
    parsed.push(comparators)
  }
  return parsed
}

const holds = (comparator: Comparator, version: Version): boolean => {
  const order = compare(version, comparator.v)
  if (comparator.op === '=') return order === 0
  if (comparator.op === '>=') return order >= 0
  if (comparator.op === '>') return order > 0
  if (comparator.op === '<') return order < 0
  return order <= 0
}

/** Whether `range` is a range this module understands (the npm subset: no `1.2.3 - 2.0.0` hyphen ranges). */
export const isVersionRange = (text: string): boolean => parseRange(text) !== undefined

/** Whether `version` satisfies `range`; an unparseable version or range satisfies nothing. */
export const satisfiesRange = (options: { readonly version: string; readonly range: string }): boolean => {
  const version = parseVersion(options.version)
  const sets = parseRange(options.range)
  if (version === undefined || sets === undefined) return false
  return sets.some(set => set.every(comparator => holds(comparator, version)))
}
