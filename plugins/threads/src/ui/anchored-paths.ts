import { InlineRefs } from '@notrecode/web-plugin/inline-refs'
import { KernelClient } from '@notrecode/web-plugin/client'
import { codePath, linkTarget } from '@notrecode/web-plugin/markdown-blocks'
import { Effect, Schema } from 'effect'
import { anchorRevision, type MessageAnchor } from '../contracts.ts'

/**
 * The files an anchored answer names, as the revision it was written against held them (`vcs.paths`): a link to one
 * opens that version, and a path that was no file there stays code, as a revision that resolves to nothing does.
 */

/** What one anchored answer's paths turned out to be: the commit they were read at, and which were files there. */
export const AnchorRead = Schema.Struct({
  /** `null`: the revision could not be read (gone, or no VCS plugin), and the answer's links open the current files. */
  commitId: Schema.NullOr(Schema.String),
  present: Schema.Array(Schema.String),
  /** How many reads failed: the first failure is read once more after `retryAfter`, the second leaves the links live. */
  failures: Schema.Number,
})
export type AnchorRead = typeof AnchorRead.Type

/** The answer's anchor and the thread it is in: what a read asks about. */
interface Anchored {
  readonly messageId: string
  readonly threadId: string
  readonly anchor: MessageAnchor
  readonly text: string
  /** The read's failures so far: 1 makes this the one retry. */
  readonly failures: number
}

/** How long a failed read waits before its one retry: long enough for a restarting server, short enough to notice. */
const retryAfter = '3 seconds'

/**
 * A workspace path as `vcs.paths` reads it: relative to the repository, with no `./`. An absolute path or one above the
 * workspace is not asked about: its link opens the current file, as before anchors.
 */
const repoPath = (path: string): string | undefined => {
  const relative = path.replace(/^(?:\.\/)+/u, '')
  return relative === '' || relative.startsWith('/') || relative.startsWith('../') || relative.startsWith('~') ? undefined : relative
}

/** The workspace paths a message's text links or puts in a code span, as the Markdown renderer finds them. */
const pathsOf = (text: string): ReadonlyArray<string> => {
  const found = text.split(InlineRefs.inline).flatMap(piece => {
    if (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`')) {
      const inner = piece.slice(1, -1)
      return InlineRefs.of(inner) === null ? [codePath(inner)?.path ?? ''] : []
    }
    const link = InlineRefs.link.exec(piece)
    if (link === null) return []
    const raw = (link[2] ?? '').trim()
    const target = linkTarget(raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw)
    return target._tag === 'Path' ? [target.path] : []
  })
  return [...new Set(found.flatMap(path => repoPath(path) ?? []))].slice(0, 200)
}

const PathsAnswer = Schema.Struct({ commitId: Schema.String, present: Schema.Array(Schema.String) })

/** One answer's paths at its revision: the exact commit first, its change when that commit is gone. */
const read = Effect.fn('anchored paths read one')(function* (anchored: Anchored) {
  const paths = pathsOf(anchored.text)
  if (paths.length === 0) return { commitId: null, present: [], failures: 2 } satisfies AnchorRead
  const client = yield* KernelClient
  const at =
    'key' in anchored.anchor ? { revision: anchorRevision.of(anchored.anchor.key) } : { revision: anchored.anchor.commitId, fallback: anchored.anchor.changeId }
  return yield* client.invokeById('vcs.paths', { thread: anchored.threadId, ...at, paths: [...paths] }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(PathsAnswer)),
    Effect.map((answer): AnchorRead => ({ commitId: answer.commitId, present: answer.present, failures: 0 })),
    Effect.orElseSucceed((): AnchorRead => ({ commitId: null, present: [], failures: anchored.failures + 1 })),
  )
})

export class AnchoredPaths {
  static readonly repoPath = repoPath
  static readonly pathsOf = pathsOf
  /** Whether a message's paths are still to read: never read, or failed once and not retried yet. */
  static readonly due = (read: AnchorRead | undefined): boolean => read === undefined || (read.commitId === null && read.failures === 1)
  /** Every answer's read, by message id, four at a time. */
  static readonly read = Effect.fn('anchored paths read')(function* (answers: ReadonlyArray<Anchored>) {
    if (answers.some(answer => answer.failures > 0)) yield* Effect.sleep(retryAfter)
    const reads = yield* Effect.forEach(answers, answer => Effect.map(read(answer), result => [answer.messageId, result] as const), { concurrency: 4 })

    return Object.fromEntries(reads)
  })
}
