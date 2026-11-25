import { Schema } from 'effect'

/**
 * knip's JSON report turned into ratchet findings: one per unused file, export, type or dependency, keyed
 * `<workspace> <issue type>` so each workspace's count of each kind has its own cap. The findings use oxlint's diagnostic
 * shape, so `LintRatchet` (tooling/lint-ratchet) judges and lowers them exactly as it does lint warnings.
 */

const Item = Schema.Struct({ name: Schema.String, line: Schema.optional(Schema.Number) })
const Items = Schema.optional(Schema.Array(Item))

/** The issue types knip's JSON reporter lists per file; `duplicates` groups the names that export one value twice. */
const itemTypes = [
  'files',
  'dependencies',
  'devDependencies',
  'optionalPeerDependencies',
  'unlisted',
  'binaries',
  'unresolved',
  'exports',
  'nsExports',
  'types',
  'nsTypes',
  'enumMembers',
  'namespaceMembers',
  'catalog',
  'catalogReferences',
  'subpaths',
] as const

const Issue = Schema.Struct({
  file: Schema.String,
  files: Items,
  dependencies: Items,
  devDependencies: Items,
  optionalPeerDependencies: Items,
  unlisted: Items,
  binaries: Items,
  unresolved: Items,
  exports: Items,
  nsExports: Items,
  types: Items,
  nsTypes: Items,
  enumMembers: Items,
  namespaceMembers: Items,
  catalog: Items,
  catalogReferences: Items,
  subpaths: Items,
  duplicates: Schema.optional(Schema.Array(Schema.Array(Item))),
})
type Issue = typeof Issue.Type

const Report = Schema.Struct({ issues: Schema.Array(Issue) })

export interface Finding {
  readonly code: string
  readonly severity: 'warning'
  readonly message: string
  readonly filename: string
  readonly labels: ReadonlyArray<{ readonly span: { readonly line: number } }>
}

/** The deepest workspace directory holding `file`, `.` for the root package. Directories are repository-relative. */
const workspaceOf = (input: { readonly file: string; readonly workspaces: ReadonlyArray<string> }): string =>
  input.workspaces
    .filter(directory => input.file.startsWith(`${directory}/`))
    .reduce((deepest, directory) => (directory.length > deepest.length ? directory : deepest), '.')

const findingsOfIssue = (input: { readonly issue: Issue; readonly workspaces: ReadonlyArray<string> }): ReadonlyArray<Finding> => {
  const workspace = workspaceOf({ file: input.issue.file, workspaces: input.workspaces })
  const finding = (type: string, line: number | undefined, message: string): Finding => ({
    code: `${workspace} ${type}`,
    severity: 'warning',
    message,
    filename: input.issue.file,
    labels: [{ span: { line: line ?? 1 } }],
  })
  const listed = itemTypes.flatMap(type =>
    (input.issue[type] ?? []).map(item => finding(type, item.line, type === 'files' ? 'unused file' : `unused ${type} ${item.name}`)),
  )
  const duplicates = (input.issue.duplicates ?? []).map(group =>
    finding('duplicates', group[0]?.line, `duplicate exports ${group.map(item => item.name).join(', ')}`),
  )
  return [...listed, ...duplicates]
}

export class KnipFindings {
  static readonly reportFromJson = Schema.fromJsonString(Report)

  static of(input: { readonly report: typeof Report.Type; readonly workspaces: ReadonlyArray<string> }): ReadonlyArray<Finding> {
    return input.report.issues.flatMap(issue => findingsOfIssue({ issue, workspaces: input.workspaces }))
  }
}
