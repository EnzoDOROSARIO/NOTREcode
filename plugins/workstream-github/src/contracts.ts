import { Schema } from 'effect'

/**
 * The GitHub Issues backend of the workstream tracker (plans/work/workstream-backends.md B9, owner decision 1): the
 * repository is `astahmer/NOTREcode`, a phase is a milestone and a plan an issue whose body is its task list. The
 * backend reads and writes through the official `gh` CLI, reusing the backlog tracker's runner, so a test swaps a fake
 * `gh` script in and never touches the network or a person's account.
 */
export const WorkstreamGithubOptions = Schema.Struct({
  repo: Schema.optionalKey(
    Schema.Trimmed.check(Schema.isNonEmpty()).annotate({ description: 'The repository whose Issues hold the work: `owner/name`. Default astahmer/NOTREcode.' }),
  ),
  /**
   * The backend id a sync selects and a work file's `links:` will name. Default `github:<repo>`, so two repositories are
   * two bindings and a renamed team never becomes a second one.
   */
  id: Schema.optionalKey(
    Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200)).annotate({ description: 'The binding id; default `github:<repo>`.' }),
  ),
  command: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'The `gh` executable; default `gh` on PATH. A test points it at a fake script.' })),
  args: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: 'Arguments put before every `gh` call (a wrapper script, a profile flag).' })),
})
export type WorkstreamGithubOptions = typeof WorkstreamGithubOptions.Type

export const defaultRepo = 'astahmer/NOTREcode'
