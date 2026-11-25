import { Effect, FileSystem, Path, Runtime, Schema } from 'effect'

/**
 * The feature map of the `verify-maocode` skill (`.agents/skills/verify-maocode/references/feature-map.md`): one table
 * row per operation namespace, with every operation id of the registry, the commands that drive it and where its
 * recorded evidence lives. `--check` fails when the map and the registry disagree, so a new operation cannot land
 * without someone deciding where it belongs and how a user reaches it.
 */
export interface FeatureRow {
  readonly feature: string
  readonly line: number
  readonly definedIn: ReadonlyArray<string>
  readonly operations: ReadonlyArray<string>
  readonly cli: ReadonlyArray<string>
  readonly evidence: ReadonlyArray<string>
}

/** One disagreement, with the edit that resolves it. */
export interface MapFinding {
  readonly kind: 'unmapped' | 'stale' | 'duplicate' | 'evidence' | 'format'
  readonly message: string
  readonly fix: string
}

export class FeatureMapDrift extends Schema.TaggedError<FeatureMapDrift>()('FeatureMapDrift', {
  message: Schema.String,
  hint: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false
}

const ticked = (cell: string) => [...cell.matchAll(/`([^`]+)`/gu)].map(match => match[1] ?? '').filter(value => value !== '')

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/u, '')
    .replace(/\|$/u, '')
    .split('|')
    .map(cell => cell.trim())

export interface ParsedMap {
  readonly rows: ReadonlyArray<FeatureRow>
  readonly findings: ReadonlyArray<MapFinding>
}

/** Rows of the table under `## Map`; the header and separator rows are skipped. */
const parse = (text: string): ParsedMap => {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.trim() === '## Map')
  if (start === -1)
    return {
      rows: [],
      findings: [{ kind: 'format', message: 'the feature map has no `## Map` section', fix: 'Restore the `## Map` heading above the table.' }],
    }
  const rows: Array<FeatureRow> = []
  const findings: Array<MapFinding> = []
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index] ?? ''
    if (line.startsWith('## ')) break
    if (!line.startsWith('|') || /^\|\s*-/u.test(line) || /^\|\s*Feature\s*\|/u.test(line)) continue
    const columns = cells(line)
    if (columns.length !== 5) {
      findings.push({
        kind: 'format',
        message: `line ${index + 1} has ${columns.length} columns, not 5`,
        fix: 'Feature | Defined in | Operations | CLI | Evidence.',
      })
      continue
    }
    rows.push({
      feature: columns[0] ?? '',
      line: index + 1,
      definedIn: ticked(columns[1] ?? ''),
      operations: ticked(columns[2] ?? ''),
      cli: ticked(columns[3] ?? ''),
      evidence: ticked(columns[4] ?? ''),
    })
  }
  return { rows, findings }
}

/** The map against the registry: every registered operation sits in exactly one row, and no row names a removed one. */
const compare = (options: { readonly rows: ReadonlyArray<FeatureRow>; readonly operations: ReadonlyArray<string> }): ReadonlyArray<MapFinding> => {
  const registered = new Set(options.operations)
  const seen = new Map<string, string>()
  const findings: Array<MapFinding> = []
  for (const row of options.rows)
    for (const id of row.operations) {
      const earlier = seen.get(id)
      if (earlier !== undefined) findings.push({ kind: 'duplicate', message: `\`${id}\` is in both ${earlier} and ${row.feature}`, fix: `Keep it in one row.` })
      seen.set(id, row.feature)
      if (!registered.has(id))
        findings.push({
          kind: 'stale',
          message: `\`${id}\` (row ${row.feature}, line ${row.line}) is not in the operation registry`,
          fix: 'Remove it from the row, or rename it to the id `mao ops` lists now.',
        })
    }
  // One finding per namespace: a new plugin adds a dozen operations, and its row is one decision.
  const unmapped = new Map<string, Array<string>>()
  for (const id of [...registered].sort()) {
    if (seen.has(id)) continue
    const namespace = id.split('.')[0] ?? id
    unmapped.set(namespace, [...(unmapped.get(namespace) ?? []), id])
  }
  for (const [namespace, ids] of unmapped) {
    const home = options.rows.find(row => row.feature === namespace)
    const listed = ids.map(id => `\`${id}\``).join(' ')
    findings.push({
      kind: 'unmapped',
      message: `${listed} ${ids.length === 1 ? 'is' : 'are'} registered but the feature map does not list ${ids.length === 1 ? 'it' : 'them'}`,
      fix:
        home === undefined
          ? `Add a \`${namespace}\` row: its operations, the command that drives them (\`mao ops describe ${ids[0]}\`) and their evidence (or \`none\`).`
          : `Add ${ids.length === 1 ? 'it' : 'them'} to the \`${namespace}\` row (line ${home.line}) and name evidence of ${ids.length === 1 ? 'its' : 'their'} own if any.`,
    })
  }
  return findings
}

/** Evidence and source paths must resolve: a file, a directory (`dir/`), or `dir/prefix*` matching at least one file. */
const evidence = Effect.fn('feature-map evidence')(function* (options: { readonly rows: ReadonlyArray<FeatureRow>; readonly repoRoot: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const findings: Array<MapFinding> = []
  const resolves = (entry: string) =>
    Effect.gen(function* () {
      if (entry === 'none') return true
      const star = entry.indexOf('*')
      if (star === -1) return yield* fs.exists(path.join(options.repoRoot, entry))
      const directory = path.dirname(entry.slice(0, star) + 'x')
      const prefix = path.basename(entry.slice(0, star) + 'x').slice(0, -1)
      const full = path.join(options.repoRoot, directory)
      if (!(yield* fs.exists(full))) return false
      return (yield* fs.readDirectory(full)).some(file => file.startsWith(prefix))
    }).pipe(Effect.orElseSucceed(() => false))
  for (const row of options.rows)
    for (const entry of [...row.definedIn, ...row.evidence])
      if (!(yield* resolves(entry)))
        findings.push({
          kind: 'evidence',
          message: `\`${entry}\` (row ${row.feature}, line ${row.line}) does not resolve to a file`,
          fix: 'Point it at the artifact or test that exists now, or write `none` when the feature has no recorded evidence.',
        })
  return findings
})

const render = (findings: ReadonlyArray<MapFinding>) => findings.map(finding => `✗ ${finding.kind}: ${finding.message}\n  → ${finding.fix}`).join('\n')

/** Parse, compare with the registry, resolve evidence, render: the whole `map --check`. */
export class FeatureMap {
  static readonly parse = parse
  static readonly compare = compare
  static readonly evidence = evidence
  static readonly render = render
}
