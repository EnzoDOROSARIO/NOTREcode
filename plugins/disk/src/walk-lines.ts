import { Schema } from 'effect'
import { DiskRoot, RoleBytes } from './contracts.ts'
import type { DiskLink, DiskWalk } from './walk.ts'

/** What the walk's child is asked (`walk-child.ts` writes it, `walk-main.ts` reads it). */
export const WalkRequest = Schema.Struct({
  roots: Schema.Array(DiskRoot),
  maxFiles: Schema.Int,
  deferDependencies: Schema.Boolean,
})
export type WalkRequest = typeof WalkRequest.Type

const Link = Schema.Struct({ key: Schema.String, bytes: Schema.Number, links: Schema.Number, holders: Schema.Array(Schema.String) })

const RootUsage = Schema.Struct({
  root: DiskRoot,
  sizeBytes: Schema.Number,
  uniqueBytes: Schema.Number,
  sharedBytes: Schema.Number,
  externalBytes: Schema.Number,
  roles: RoleBytes,
  lastWriteMs: Schema.NullOr(Schema.Number),
  files: Schema.Number,
  complete: Schema.Boolean,
  dependenciesDeferred: Schema.Boolean,
  singleLinkBytes: Schema.Number,
})

/** One line of the answer. The `end` line comes last: without it the walk was cut short and nothing of it counts. */
export const WalkLine = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('root'), root: RootUsage }),
  Schema.Struct({ kind: Schema.Literal('links'), links: Schema.Array(Link) }),
  Schema.Struct({
    kind: Schema.Literal('end'),
    files: Schema.Number,
    dirs: Schema.Number,
    elapsedMs: Schema.Number,
    errors: Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
    truncated: Schema.Boolean,
  }),
])
export type WalkLine = typeof WalkLine.Type

/** Linked files per line: a package store holds hundreds of thousands, and the server decodes one line at a time. */
const LINKS_PER_LINE = 500

export function* walkLines(walk: DiskWalk): Generator<WalkLine> {
  for (const root of walk.roots) yield { kind: 'root', root }
  for (let at = 0; at < walk.links.length; at += LINKS_PER_LINE) yield { kind: 'links', links: walk.links.slice(at, at + LINKS_PER_LINE) }
  yield { kind: 'end', files: walk.files, dirs: walk.dirs, elapsedMs: walk.elapsedMs, errors: walk.errors, truncated: walk.truncated }
}

/** The walk the lines describe, or `undefined` when they stop before the `end` line. */
export const walkOfLines = (lines: ReadonlyArray<WalkLine>): DiskWalk | undefined => {
  const roots: Array<DiskWalk['roots'][number]> = []
  const links: Array<DiskLink> = []
  for (const line of lines) {
    if (line.kind === 'root') roots.push(line.root)
    else if (line.kind === 'links') for (const link of line.links) links.push(link)
    else return { roots, links, files: line.files, dirs: line.dirs, elapsedMs: line.elapsedMs, errors: line.errors, truncated: line.truncated }
  }

  return undefined
}
