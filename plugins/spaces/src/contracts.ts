import { maxDraftCharacters } from '@maocode/drafts'
import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * A space is a titled tree of Markdown pages that people and agents edit at the same time. The tree is this plugin's;
 * each page body is a drafts document (`@maocode/drafts`), so an agent edit and a person typing merge in the same CRDT
 * instead of overwriting one another.
 *
 * This file is the wire contract: a page is addressed by uuid or by path (`launch/plan`), every body edit runs as a
 * server-side Yjs edit, and a history keeps one revision per agent edit plus checkpoints of human edits.
 *
 * Adopted, not built: Yjs (MIT, the version drafts pins) for the same reasons drafts gives (pure TypeScript, one update
 * format, a trivial merge). See plugins/spaces/README.md and plans/spaces.md.
 */

/** Characters one page body holds, the contract bound. The drafts configuration may set a lower one; a refusal says so. */
export const maxPageCharacters = maxDraftCharacters

/** Rows `spaces.page.history` returns at most. */
export const maxHistoryLimit = 200

/** Pages `spaces.page.history` returns by default. */
export const defaultHistoryLimit = 50

/** The Markdown characters a page edit may add or remove in one call: the whole bound, shared with `drafts`. */
const PageText = Schema.String.check(Schema.isMaxLength(maxPageCharacters))

const Millis = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** A space, by uuid or slug. */
const SpaceAddress = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(400))

/** A page, by uuid or by the full path agents hold (`launch/plan/risks`). */
const PageAddress = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(2_000))

/** A title labels a space or a page; the body lives in the CRDT. Trimmed at the boundary. */
const Title = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200))

/** A reference to something else (a thread, a project, a participant): the id only, never a copy of its content. */
const Reference = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200))

/** The scope a space belongs to. `ref` names the thread or project; a team space has none. */
export const SpaceScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('thread'), ref: Reference }),
  Schema.Struct({ kind: Schema.Literal('project'), ref: Reference }),
  Schema.Struct({ kind: Schema.Literal('team') }),
])
export type SpaceScope = typeof SpaceScope.Type

/** A scope as it is stored and returned: a team scope reads back with a null ref. */
export const SpaceScopeSummary = Schema.Struct({ kind: Schema.Literals(['thread', 'project', 'team']), ref: Schema.NullOr(Reference) })
export type SpaceScopeSummary = typeof SpaceScopeSummary.Type

/** A space without its pages. The tree comes from `spaces.get`. */
export const SpaceSummary = Schema.Struct({
  id: Schema.String,
  /** The path segment agents use: unique across the installation, derived from the title. */
  slug: Schema.String,
  title: Title,
  scope: SpaceScopeSummary,
  /** The participant id that created it, kept as a reference. */
  createdBy: Schema.String,
  createdAt: Millis,
  updatedAt: Millis,
})
export type SpaceSummary = typeof SpaceSummary.Type

/** One page without its body: metadata and the path agents address it by. */
export const PageSummary = Schema.Struct({
  id: Schema.String,
  spaceId: Schema.String,
  /** The parent page, or null at the root of a space. */
  parentId: Schema.NullOr(Schema.String),
  /** The last path segment; unique among its siblings. */
  slug: Schema.String,
  title: Title,
  /** `<space-slug>/<page-slug>[/<child-slug>…]`: the address agents and paths use. */
  path: Schema.String,
  /** The order among its siblings, the order of creation. */
  position: Count,
  /** The drafts document that holds the body: what a co-editing client opens with `drafts.get`. */
  draftId: Schema.String,
  createdBy: Schema.String,
  createdAt: Millis,
  updatedAt: Millis,
})
export type PageSummary = typeof PageSummary.Type

/** A page and its whole body, at one version: what a read, a write and a restore all return. */
export const PageView = Schema.Struct({
  page: PageSummary,
  text: Schema.String,
  /** `drafts.get`'s log position: pass it to `spaces.page.write` as `baseVersion` so a stale whole-body write fails. */
  version: Count,
  /** The newest revision of this page, or 0 when a history was never written. */
  rev: Count,
  /** True when `maxChars` cut the body, so a caller never mistakes a prefix for the page. */
  truncated: Schema.Boolean,
})
export type PageView = typeof PageView.Type

/** Who wrote a revision and why. `agent` is an operation, `human` a checkpoint of a person's edits, `restore` a rewind. */
export const RevisionKind = Schema.Literals(['agent', 'human', 'restore'])
export type RevisionKind = typeof RevisionKind.Type

/** One revision: the whole body at a point in time. The history stores text only, no CRDT delta. */
export const PageRevision = Schema.Struct({
  rev: Count,
  at: Millis,
  author: Schema.String,
  kind: RevisionKind,
  text: Schema.String,
})
export type PageRevision = typeof PageRevision.Type

/** A page and its revisions, newest first. */
export const PageHistory = Schema.Struct({ page: PageSummary, revisions: Schema.Array(PageRevision) })
export type PageHistory = typeof PageHistory.Type

export class SpaceNotFound extends Schema.TaggedError<SpaceNotFound>()('SpaceNotFound', {
  space: Schema.String,
  hint: Schema.String,
}) {}

export class PageNotFound extends Schema.TaggedError<PageNotFound>()('PageNotFound', {
  page: Schema.String,
  hint: Schema.String,
}) {}

/** A whole-body write read one version and the page moved since: the text is unchanged and the caller re-reads. */
export class PageChangedSinceRead extends Schema.TaggedError<PageChangedSinceRead>()('PageChangedSinceRead', {
  page: Schema.String,
  expected: Count,
  actual: Count,
  hint: Schema.String,
}) {}

/** A patch anchor matched zero or several times; no edit of the call was applied. */
export class PatchAnchorFailed extends Schema.TaggedError<PatchAnchorFailed>()('PatchAnchorFailed', {
  find: Schema.String,
  matches: Count,
  hint: Schema.String,
}) {}

/** An append named a heading the page does not have; the page is unchanged. */
export class AppendTargetNotFound extends Schema.TaggedError<AppendTargetNotFound>()('AppendTargetNotFound', {
  under: Schema.String,
  /** The page's headings, so the caller can pick one without another read. */
  headings: Schema.Array(Schema.String),
  hint: Schema.String,
}) {}

/** The page's newest revision is older than the one a restore named (a retention bound removed it). */
export class RevisionNotFound extends Schema.TaggedError<RevisionNotFound>()('RevisionNotFound', {
  page: Schema.String,
  rev: Count,
  hint: Schema.String,
}) {}

/** The installation holds its maximum pages. */
export class PageLimitReached extends Schema.TaggedError<PageLimitReached>()('PageLimitReached', {
  pages: Count,
  limit: Count,
  hint: Schema.String,
}) {}

/** A page body is a drafts document, so it is bounded by the drafts configuration, not by a second setting. */
export class PageTooLarge extends Schema.TaggedError<PageTooLarge>()('PageTooLarge', {
  characters: Count,
  limit: Count,
  hint: Schema.String,
}) {}

/** The plugin a body operation needs is not loaded; the tree operations keep working. */
export class SpacesDependencyMissing extends Schema.TaggedError<SpacesDependencyMissing>()('SpacesDependencyMissing', {
  plugin: Schema.String,
  hint: Schema.String,
}) {}

export class SpacesStorageFailure extends Schema.TaggedError<SpacesStorageFailure>()('SpacesStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class SpacesInputInvalid extends Schema.TaggedError<SpacesInputInvalid>()('SpacesInputInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const NotFound = Schema.Union([SpaceNotFound, PageNotFound])
const Storage = Schema.Union([SpacesStorageFailure, SpacesInputInvalid])
const Body = Schema.Union([SpacesDependencyMissing, PageTooLarge, SpacesStorageFailure])

export const spacesCreate = defineOperation({
  id: 'spaces.create',
  kind: 'mutation',
  description:
    'Create a space: a titled tree of Markdown pages scoped to a thread, a project or the team. The slug (its path segment) comes from the title and is made unique. Runs only when the user asked. Returns the space; add pages with `spaces_page_create`.',
  input: Schema.Struct({ title: Title, scope: SpaceScope }),
  output: Schema.Struct({ space: SpaceSummary }),
  error: Storage,
})

export const spacesList = defineOperation({
  id: 'spaces.list',
  kind: 'query',
  description: 'List spaces, newest first, without their pages or bodies. `scope` keeps the spaces of one thread, project or the team. Read-only.',
  input: Schema.Struct({ scope: Schema.optionalKey(SpaceScope) }),
  output: Schema.Struct({ spaces: Schema.Array(SpaceSummary) }),
  error: SpacesStorageFailure,
})

export const spacesGet = defineOperation({
  id: 'spaces.get',
  kind: 'query',
  description: 'Read one space and its whole page tree, each page with its path, without any body. Use `spaces_page_read` for a body. Read-only.',
  input: Schema.Struct({ space: SpaceAddress }),
  output: Schema.Struct({ space: SpaceSummary, pages: Schema.Array(PageSummary) }),
  error: Schema.Union([SpaceNotFound, SpacesStorageFailure]),
})

export const spacesRemove = defineOperation({
  id: 'spaces.remove',
  kind: 'mutation',
  description:
    'Delete a space, every page under it and their bodies. Runs only when the user asked. Irreversible: `confirm: true` is required. A failed read aborts the whole removal instead of deleting part of it.',
  input: Schema.Struct({ space: SpaceAddress, confirm: Schema.Literal(true) }),
  output: Schema.Struct({ removed: SpaceSummary, pages: Count }),
  error: Schema.Union([SpaceNotFound, SpacesDependencyMissing, SpacesStorageFailure]),
})

export const spacesPageCreate = defineOperation({
  id: 'spaces.page.create',
  kind: 'mutation',
  description:
    'Create a page under a space, or under `parent` (a page path), with an optional starting Markdown text. Runs only when the user asked. The slug is derived from the title and made unique among its siblings. Returns the page, its path and its body at the first revision.',
  input: Schema.Struct({
    space: SpaceAddress,
    title: Title,
    parent: Schema.optionalKey(PageAddress),
    text: Schema.optionalKey(PageText),
  }),
  output: PageView,
  error: Schema.Union([NotFound, Body, PageLimitReached]),
})

export const spacesPageRead = defineOperation({
  id: 'spaces.page.read',
  kind: 'query',
  description:
    'Read one page by path (`launch/plan`) or uuid: its metadata, its whole Markdown body, the `version` a whole-body write must pass as `baseVersion`, and the newest revision. `maxChars` returns a prefix and sets `truncated`. Read-only.',
  input: Schema.Struct({
    page: PageAddress,
    maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxPageCharacters }))),
  }),
  output: PageView,
  error: Schema.Union([NotFound, Body]),
})

export const spacesPageWrite = defineOperation({
  id: 'spaces.page.write',
  kind: 'mutation',
  description:
    'Replace the whole body of a page. Runs only when the user asked. Pass the `version` from `spaces_page_read` as `baseVersion`: when the page moved since (another edit, a person typing), the call fails `PageChangedSinceRead` and nothing changes, so a whole-body write never silently overwrites someone. Returns the body after the edit.',
  input: Schema.Struct({ page: PageAddress, text: PageText, baseVersion: Count }),
  output: PageView,
  error: Schema.Union([NotFound, Body, PageChangedSinceRead]),
})

export const spacesPageAppend = defineOperation({
  id: 'spaces.page.append',
  kind: 'mutation',
  description:
    'Append Markdown to a page without reading it first. Runs only when the user asked. `under` names a heading (any level): the text lands at the end of that section instead of the end of the page. Merges with people typing, so it needs no `baseVersion`. Returns the body after the edit.',
  input: Schema.Struct({ page: PageAddress, text: PageText, under: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200))) }),
  output: PageView,
  error: Schema.Union([NotFound, Body, AppendTargetNotFound]),
})

export const spacesPagePatch = defineOperation({
  id: 'spaces.page.patch',
  kind: 'mutation',
  description:
    'Replace exact text fragments in a page body without replacing the whole body. Runs only when the user asked. Each `find` must match exactly once, or the call fails `PatchAnchorFailed` and no edit of the call is applied: include enough surrounding text to be unambiguous. Merges with people typing. Returns the body after the edits.',
  input: Schema.Struct({
    page: PageAddress,
    edits: Schema.NonEmptyArray(
      Schema.Struct({
        find: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(maxPageCharacters)),
        replace: Schema.String.check(Schema.isMaxLength(maxPageCharacters)),
      }),
    ),
  }),
  output: PageView,
  error: Schema.Union([NotFound, Body, PatchAnchorFailed]),
})

export const spacesPageHistory = defineOperation({
  id: 'spaces.page.history',
  kind: 'query',
  description:
    'List a page’s revisions, newest first: one per agent edit, one per human checkpoint (at most every 60 seconds or when the author changes) and one per restore. Each carries its whole text, so a caller can restore any of them. Read-only.',
  input: Schema.Struct({
    page: PageAddress,
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxHistoryLimit }))),
  }),
  output: PageHistory,
  error: Schema.Union([NotFound, Body]),
})

export const spacesPageRestore = defineOperation({
  id: 'spaces.page.restore',
  kind: 'mutation',
  description:
    'Rewind a page to an earlier revision by applying its text as a new edit, never by rewriting history. Runs only when the user asked. People editing the page at that moment keep their editors in sync: they receive the rewind as a normal update. Returns the restored body and the new revision number.',
  input: Schema.Struct({ page: PageAddress, rev: Count }),
  output: PageView,
  error: Schema.Union([NotFound, Body, RevisionNotFound]),
})

export const spacesPageRemove = defineOperation({
  id: 'spaces.page.remove',
  kind: 'mutation',
  description:
    'Delete a page, every page under it and their bodies. Runs only when the user asked. Irreversible: `confirm: true` is required. A failed read aborts the whole removal instead of deleting part of it.',
  input: Schema.Struct({ page: PageAddress, confirm: Schema.Literal(true) }),
  output: Schema.Struct({ removed: PageSummary, pages: Count }),
  error: Schema.Union([NotFound, Body]),
})

export const spacesPageMove = defineOperation({
  id: 'spaces.page.move',
  kind: 'mutation',
  description:
    'Move a page under another page of the same space, or back to the root when `parent` is omitted. Runs only when the user asked. The path changes; agents holding the old path get `PageNotFound` naming the new siblings. Returns the moved page.',
  input: Schema.Struct({ page: PageAddress, parent: Schema.optionalKey(PageAddress) }),
  output: Schema.Struct({ page: PageSummary }),
  error: Schema.Union([NotFound, SpacesDependencyMissing, SpacesInputInvalid, SpacesStorageFailure]),
})

export const spacesPageRename = defineOperation({
  id: 'spaces.page.rename',
  kind: 'mutation',
  description:
    'Change a page title. Runs only when the user asked. The slug and path stay as they are, so an address an agent or a person already holds keeps working. Returns the renamed page.',
  input: Schema.Struct({ page: PageAddress, title: Title }),
  output: Schema.Struct({ page: PageSummary }),
  error: Schema.Union([NotFound, SpacesDependencyMissing, SpacesStorageFailure]),
})

/** How members decides a `spaces.*` call: the scope of the space a page or a space id belongs to. */
export const spacesScopeOf = defineOperation({
  id: 'spaces.scopeOf',
  kind: 'query',
  description:
    'Resolve the scope of a space or a page, for a guard that decides a `spaces.*` call on it: the thread or project it belongs to, or neither for a team space. Internal: members calls it, no channel exposes it. Read-only.',
  input: Schema.Struct({ spaceId: Schema.optionalKey(Schema.String), page: Schema.optionalKey(PageAddress) }),
  output: Schema.Struct({ thread: Schema.NullOr(Reference), project: Schema.NullOr(Reference) }),
  error: Schema.Union([NotFound, Storage]),
})

export const operations = [
  spacesCreate,
  spacesList,
  spacesGet,
  spacesRemove,
  spacesPageCreate,
  spacesPageRead,
  spacesPageWrite,
  spacesPageAppend,
  spacesPagePatch,
  spacesPageHistory,
  spacesPageRestore,
  spacesPageRemove,
  spacesPageMove,
  spacesPageRename,
  spacesScopeOf,
]
