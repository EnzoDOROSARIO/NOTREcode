import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'

export const CloudProvider = Schema.Literals(['codex', 'claude'])
export type CloudProvider = typeof CloudProvider.Type

/** `unknown` is a fact nobody could read without asking the provider: never shown as a yes or a no. */
const Answer = Schema.Literals(['yes', 'no', 'unknown'])

const ChangedFile = Schema.Struct({
  path: Schema.String,
  /** git does not track the file yet: neither provider's CLI takes it along. */
  untracked: Schema.Boolean,
  /** Its name is one a key, a password file or an `.env` carries. The content is never read. */
  looksSecret: Schema.Boolean,
})

/** Paths or branch names, cut to what a person reads, with how many there are and, when the list is cut, how many it leaves out. */
const Names = Schema.Struct({ names: Schema.Array(Schema.String), total: Schema.Int, more: Schema.optionalKey(Schema.Int) })
export type Names = typeof Names.Type

/** The folder as git sees it, because both CLIs read it through git. Remote facts are as of the last fetch. */
export const CodeState = Schema.Struct({
  root: Schema.String,
  /** `<host>/<owner>/<repository>` of `origin`, without any sign-in the address holds; null with no origin or a local one. */
  origin: Schema.NullOr(Schema.Struct({ host: Schema.String, repository: Schema.String })),
  /** An `origin` exists, whether or not its address names a host. */
  hasOrigin: Schema.Boolean,
  /** Null on a detached HEAD, which is what a jj workspace shows. */
  branch: Schema.NullOr(Schema.String),
  /** Null before the first commit. */
  commit: Schema.NullOr(Schema.String),
  /** Whether a remote branch held this commit at the last fetch. */
  commitOnRemote: Schema.Boolean,
  /** Whether `origin/<branch>` pointed at this very commit at the last fetch. */
  branchOnOrigin: Schema.Literals(['same', 'different', 'missing']),
  /** Commits of the current branch no remote branch holds. */
  unpushedCommits: Schema.Int,
  branches: Names,
  changed: Schema.Struct({
    files: Schema.Array(ChangedFile),
    total: Schema.Int,
    /** How many `files` leaves out, when it is cut. */
    more: Schema.optionalKey(Schema.Int),
    /** Edits to files git tracks, counted over every change, without the ones named like keys. */
    edited: Names,
    /** Edits to tracked files named like keys, counted over every change. */
    editedSecrets: Names,
  }),
  /** Tracked files whose name looks like a key or a password file: part of any copy of the repository. */
  trackedSecrets: Names,
})
export type CodeState = typeof CodeState.Type

const Action = Schema.Struct({
  action: Schema.Literals(['start', 'follow', 'send', 'stop', 'bring-back']),
  /** `script`: the official CLI does it unattended. `person`: only a person can, in a terminal or on the web. */
  how: Schema.Literals(['script', 'person', 'none']),
  detail: Schema.String,
})

const CloudAccount = Schema.Struct({
  account: Schema.String,
  signedIn: Answer,
  /** The plan name the last sign-in or usage read gave; null when none did. */
  plan: Schema.NullOr(Schema.String),
  /** Whether the provider's page lists that plan for cloud sessions. The provider can still refuse. */
  planListed: Answer,
})

const Leaves = Schema.Struct({
  what: Schema.String,
  when: Schema.Literals(['always', 'maybe', 'only-if-asked']),
  /** The files or branches concerned, by name. */
  names: Schema.optionalKey(Names),
})

export const ProviderPreview = Schema.Struct({
  provider: CloudProvider,
  cli: Schema.Struct({
    version: Schema.NullOr(Schema.String),
    /** Whether this version has the cloud flags. */
    supports: Answer,
    detail: Schema.String,
  }),
  accounts: Schema.Array(CloudAccount),
  /** Why no account is listed, when none is. */
  accountsDetail: Schema.NullOr(Schema.String),
  /** What the cloud session would work on. */
  works: Schema.String,
  leaves: Schema.Array(Leaves),
  /** Claude Code only: whether a plain `claude --cloud` would upload a copy of the repository. */
  upload: Schema.Literals(['yes', 'maybe', 'only-if-asked', 'no']),
  warnings: Schema.Array(Schema.String),
  unknown: Schema.Array(Schema.String),
  actions: Schema.Array(Action),
})
export type ProviderPreview = typeof ProviderPreview.Type

export class CloudPreviewFailed extends Schema.TaggedError<CloudPreviewFailed>()('CloudPreviewFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const cloudPreview = defineOperation({
  id: 'cloud.preview',
  kind: 'query',
  exposure: ['ui'],
  description:
    'What starting a Codex cloud or Claude Code cloud session from a folder would do: which commit it would work on, what would leave this machine (files and branches by name, never their content, with the ones that look like keys flagged), which accounts have a plan the provider lists, and which actions its official CLI supports. It starts nothing, uploads nothing and contacts no provider; what it cannot read without that is reported as unknown.',
  input: Schema.Struct({
    path: Schema.optionalKey(Schema.NonEmptyString).annotate({
      description:
        'A folder of the repository. Default: the workspace of the calling thread. Only the owner, acting for themselves, may name a folder outside it.',
    }),
    provider: Schema.optionalKey(CloudProvider).annotate({ description: 'Only this provider. Default: both.' }),
  }),
  output: Schema.Struct({ code: CodeState, providers: Schema.Array(ProviderPreview) }),
  error: CloudPreviewFailed,
})
