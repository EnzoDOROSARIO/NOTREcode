import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'
import { CommentSide, DiffFile, humansOnly, ReviewError, ReviewsFailure } from './contracts.ts'

/**
 * A thread's whole change set (`reviews.threadDiff`, `reviews.threadComment`): schemas and operations of their own, so the
 * page's thread panel — which imports `./contracts.ts` for `Review` — does not carry them; the Review panel's lazy island
 * (`plugins/reviews/src/ui/review.ts`) and the screens that read them load this module instead.
 */

/**
 * A line comment on a thread's whole change set, independent of a review: it anchors to a line of the thread's diff
 * against its base and rides the next message a person sends to the thread.
 */
export const ThreadComment = Schema.Struct({
  id: Schema.String,
  file: Schema.String,
  line: Schema.Int,
  side: CommentSide,
  /** The hunk of the thread's current diff that holds the anchor; null when the diff no longer shows that line. */
  hunk: Schema.NullOr(Schema.Int),
  body: Schema.String,
  author: Schema.String,
  at: Schema.Number,
  delivered: Schema.Boolean,
})
export type ThreadComment = typeof ThreadComment.Type

/** Totals over a thread's change set: file count and added, removed and binary lines. */
const ThreadDiffStats = Schema.Struct({
  files: Schema.Int,
  additions: Schema.Int,
  deletions: Schema.Int,
  binary: Schema.Int,
})

/** One repository of a multi-repo thread workspace that holds changes. */
const ThreadDiffRepo = Schema.Struct({ name: Schema.String, base: Schema.String })

/**
 * One file of a thread's change set, with what a reviewer's Viewed mark needs: `fingerprint` names this version of the
 * file's change, and `viewed` is true while the mark was set on this same version. A later edit of the file is a new
 * fingerprint, so it reads as not viewed again (GitHub's Viewed checkbox; dshfiles `diff-viewed`).
 */
export const ThreadDiffFile = Schema.Struct({
  ...DiffFile.fields,
  fingerprint: Schema.String,
  viewed: Schema.Boolean,
})
export type ThreadDiffFile = typeof ThreadDiffFile.Type

/** A thread's whole change set against the base its workspace branched from, grouped by file. */
export const ThreadDiff = Schema.Struct({
  threadId: Schema.String,
  /** The revision the workspace branched from; empty when the thread has none yet. */
  base: Schema.String,
  /** `jj`: the workspace against its base; `none`: no workspace yet (see `note`). */
  source: Schema.Literals(['jj', 'none']),
  files: Schema.Array(ThreadDiffFile),
  stats: ThreadDiffStats,
  /** One entry per member repository of a multi-repo workspace; empty for a single-repo project. */
  repos: Schema.Array(ThreadDiffRepo),
  comments: Schema.Array(ThreadComment),
  truncated: Schema.Boolean,
  /** Why `source` is `none`: what to run to get a workspace, or that workspace-jj is not loaded. */
  note: Schema.NullOr(Schema.String),
})
export type ThreadDiff = typeof ThreadDiff.Type

export const reviewsThreadDiff = defineOperation({
  id: 'reviews.threadDiff',
  kind: 'query',
  description:
    "A thread's whole change set against the base its workspace branched from: every file with its hunks, added and removed lines, renames and binary markers, the totals, and the line comments on it. Read-only. A patch over `maxBytes` (default 60000) is cut at a file boundary and `truncated` is true.",
  input: Schema.Struct({
    threadId: Schema.String.annotate({ description: 'The thread whose workspace is reviewed.' }),
    maxBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 5_000_000 }))),
  }),
  output: ThreadDiff,
  error: ReviewsFailure,
})

export const reviewsThreadComment = defineOperation({
  id: 'reviews.threadComment',
  kind: 'mutation',
  description: `Comments on \`file:line\` of a thread's change set, with or without a review open (\`side: "old"\` for a deleted line). It reaches the agent with the next message you send to the thread. ${humansOnly}`,
  input: Schema.Struct({
    threadId: Schema.String.annotate({ description: 'The thread whose change set is commented on.' }),
    file: Schema.NonEmptyString,
    line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    side: Schema.optionalKey(CommentSide),
    body: Schema.NonEmptyString,
  }),
  output: ThreadComment,
  error: ReviewError,
})

/** One file's Viewed mark as stored: the version of its change it was set on. */
export const ViewedMark = Schema.Struct({ path: Schema.String, fingerprint: Schema.String, viewed: Schema.Boolean })
export type ViewedMark = typeof ViewedMark.Type

export const reviewsMarkViewed = defineOperation({
  id: 'reviews.markViewed',
  kind: 'mutation',
  description:
    "Marks files of a thread's change set as viewed (or not, with `viewed: false`) for the version `reviews.threadDiff` showed: each file's `fingerprint`. A file the agent changes again reads as not viewed. Runs only when the user asked.",
  input: Schema.Struct({
    threadId: Schema.String.annotate({ description: 'The thread whose change set is reviewed.' }),
    files: Schema.Array(
      Schema.Struct({
        path: Schema.NonEmptyString.annotate({ description: 'The file path as `reviews.threadDiff` lists it.' }),
        fingerprint: Schema.NonEmptyString.annotate({ description: "The file's `fingerprint` from `reviews.threadDiff`: the version being marked." }),
      }),
    )
      .check(Schema.isMinLength(1), Schema.isMaxLength(5_000))
      .annotate({ description: 'The files to mark, each with the version it was read at.' }),
    viewed: Schema.Boolean.annotate({ description: 'true marks the files viewed; false clears their marks.' }),
  }),
  output: Schema.Array(ViewedMark),
  error: ReviewsFailure,
})

/** The operations of a thread's change set, registered by `reviewsPlugin` next to the review ones. */
export const threadDiffOperations = [reviewsThreadDiff, reviewsThreadComment, reviewsMarkViewed]
