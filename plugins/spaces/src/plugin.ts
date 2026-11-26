import {
  draftsCreate,
  DraftInputInvalid,
  draftsGet,
  DraftLimitReached,
  draftsRemove,
  DraftNotFound,
  DraftStorageFailure,
  DraftTooLarge,
  draftsUpdate,
} from '@maocode/drafts'
import { contribute, CurrentInvocation, definePlugin, type InvokeError, Kernel, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Context, Effect, Option, Result, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { PageAddresses } from './address.ts'
import { SpaceDocuments } from './apply.ts'
import { checkpointDue } from './checkpoints.ts'
import {
  type PageSummary,
  type PageView,
  PageChangedSinceRead,
  PageLimitReached,
  PageNotFound,
  PageTooLarge,
  RevisionNotFound,
  type RevisionKind,
  type SpaceScopeSummary,
  type SpaceSummary,
  spacesCreate,
  SpacesDependencyMissing,
  spacesGet,
  SpacesInputInvalid,
  spacesList,
  spacesPageAppend,
  spacesPageCreate,
  spacesPageHistory,
  spacesPageMove,
  spacesPagePatch,
  spacesPageRead,
  spacesPageRemove,
  spacesPageRename,
  spacesPageRestore,
  spacesPageWrite,
  spacesRemove,
  spacesScopeOf,
  SpacesStorageFailure,
  SpaceNotFound,
  operations,
} from './contracts.ts'
import { defaultHistoryLimit } from './contracts.ts'
import { defaultsOf, SpacesOptions } from './settings.ts'
import { makeStore, migrations } from './store.ts'
import { PageText } from './text-ops.ts'

/**
 * Spaces: a titled tree of Markdown pages people and agents edit at the same time. The tree, the revision history, pins
 * and backlinks are this plugin's SQLite rows; a page body is a drafts document, so an agent edit is a server-side Yjs
 * delta that merges with a person typing instead of replacing the body.
 *
 * Authz: this plugin exposes the operations and their tool metadata; which right a call needs on which scope is decided by
 * members (chunk C6 of plans/spaces.md), through `spaces.scopeOf`. Until that lands the plugin is opt-in and not wired
 * into any exposure group.
 */

/**
 * A page body's draft is being edited by this plugin, so the human checkpoint must not also write a revision. Exported so
 * a test can prove an agent edit carries it and a person's does not: the guard is invisible in the result otherwise.
 */
export const AgentPageEdit = Context.Reference<boolean>('maocode/spaces/agentPageEdit', { defaultValue: () => false })

const boundsOf = (options: SpacesOptions) => ({
  maxPages: options.maxPages ?? defaultsOf.maxPages,
  maxRevisionsPerPage: options.maxRevisionsPerPage ?? defaultsOf.maxRevisionsPerPage,
})

const storage = (message: string, hint: string) => new SpacesStorageFailure({ message, hint })

const exposureEntries = [
  {
    _tag: 'Tool',
    operation: spacesCreate.id,
    title: 'Create a space',
    cli: { capabilities: [] },
    render: { _tag: 'Text', lines: ['created {space.slug} — {space.title}'] },
  },
  {
    _tag: 'Tool',
    operation: spacesList.id,
    title: 'List spaces',
    cli: { capabilities: [] },
    render: {
      _tag: 'Table',
      rows: 'spaces',
      columns: [
        { label: 'SLUG', value: '{slug}' },
        { label: 'TITLE', value: '{title}' },
        { label: 'SCOPE', value: '{scope.kind}' },
        { label: 'UPDATED', value: '{updatedAt|time}' },
      ],
      empty: 'No spaces yet; create one with `mao spaces create <title> --scope thread --ref <thread>`.',
    },
  },
  {
    _tag: 'Tool',
    operation: spacesGet.id,
    title: 'Show a space and its pages',
    cli: { positional: ['space'], capabilities: [] },
    complete: { space: { list: spacesList.id, rows: 'spaces', value: 'slug' } },
    render: {
      _tag: 'Text',
      lines: [{ each: 'pages', lines: ['{path}\t{title}'], empty: 'no pages yet.' }],
    },
  },
  {
    _tag: 'Tool',
    operation: spacesRemove.id,
    title: 'Delete a space',
    destructive: true,
    cli: { positional: ['space'], capabilities: [] },
    complete: { space: { list: spacesList.id, rows: 'spaces', value: 'slug' } },
    render: { _tag: 'Text', lines: ['removed {removed.slug} and {pages} page(s)'] },
  },
  {
    _tag: 'Tool',
    operation: spacesPageCreate.id,
    title: 'Create a page',
    cli: { positional: ['space', 'title'], capabilities: [] },
    render: { _tag: 'Text', lines: ['created {page.path}'] },
  },
  {
    _tag: 'Tool',
    operation: spacesPageRead.id,
    title: 'Read a page',
    cli: { positional: ['page'], capabilities: [] },
    render: {
      _tag: 'Text',
      lines: ['{page.title}', { status: '{page.path} · version {version} · rev {rev}' }, '', '{text}'],
    },
  },
  { _tag: 'Tool', operation: spacesPageWrite.id, title: 'Replace a page body', cli: { positional: ['page'], capabilities: [] } },
  { _tag: 'Tool', operation: spacesPageAppend.id, title: 'Append to a page', cli: { positional: ['page'], capabilities: [] } },
  { _tag: 'Tool', operation: spacesPagePatch.id, title: 'Patch text in a page', cli: { positional: ['page'], capabilities: [] } },
  {
    _tag: 'Tool',
    operation: spacesPageHistory.id,
    title: 'List a page’s revisions',
    cli: { positional: ['page'], capabilities: [] },
    render: {
      _tag: 'Table',
      rows: 'revisions',
      columns: [
        { label: 'REV', value: '{rev}' },
        { label: 'KIND', value: '{kind}' },
        { label: 'AUTHOR', value: '{author}' },
        { label: 'AT', value: '{at|time}' },
      ],
      empty: 'no revisions yet.',
    },
  },
  { _tag: 'Tool', operation: spacesPageRestore.id, title: 'Restore a page revision', cli: { positional: ['page', 'rev'], capabilities: [] } },
  {
    _tag: 'Tool',
    operation: spacesPageRemove.id,
    title: 'Delete a page',
    destructive: true,
    cli: { positional: ['page'], capabilities: [] },
    render: { _tag: 'Text', lines: ['removed {removed.path} and {pages} page(s)'] },
  },
  { _tag: 'Tool', operation: spacesPageMove.id, title: 'Move a page', cli: { positional: ['page'], capabilities: [] } },
  { _tag: 'Tool', operation: spacesPageRename.id, title: 'Rename a page', cli: { positional: ['page', 'title'], capabilities: [] } },
  {
    _tag: 'Internal',
    operation: spacesScopeOf.id,
    reason: 'guard seam: members resolves a page’s scope with it; no channel exposes it (chunk C6)',
  },
] as const

const exposures = exposeTools({ name: 'spaces', entries: exposureEntries })

/**
 * The drafts operations a page body needs. A space can be listed and its tree read without drafts (the tree is here);
 * every operation on a body refuses with the command that enables the missing plugin, and writes nothing.
 */
const requireDrafts: Effect.Effect<void, SpacesDependencyMissing, Kernel> = Effect.gen(function* () {
  const kernel = yield* Kernel
  const found = yield* Effect.option(kernel.operation(draftsCreate.id))
  if (Option.isSome(found)) return
  return yield* Effect.fail(
    new SpacesDependencyMissing({
      plugin: 'drafts',
      hint: 'run `mao plugins enable drafts`: a page body is a drafts document, so spaces cannot create or edit one without that plugin',
    }),
  )
}).pipe(Effect.asVoid)

type DraftError = DraftNotFound | DraftTooLarge | DraftInputInvalid | DraftStorageFailure | DraftLimitReached

/** Maps the drafts errors a page body can hit onto the page's own errors, at the call that produced them. */
const mapDraftErrors =
  (pageId: string) =>
  <A, R>(effect: Effect.Effect<A, DraftError | InvokeError, R>): Effect.Effect<A, PageTooLarge | SpacesStorageFailure | InvokeError, R> =>
    effect.pipe(
      Effect.catchTags({
        DraftNotFound: () =>
          Effect.fail(
            storage(`the body draft of page ${pageId} is missing`, 'read the page again; if its body stays missing, remove the page and create it again'),
          ),
        DraftTooLarge: (error: DraftTooLarge) =>
          Effect.fail(
            new PageTooLarge({
              characters: error.characters,
              limit: error.limit,
              hint: 'shorten the page or raise plugins.builtin.drafts.config.maxCharacters; the rejected edit changed nothing',
            }),
          ),
        DraftStorageFailure: (error: DraftStorageFailure) => Effect.fail(storage(error.message, error.hint)),
        DraftInputInvalid: (error: DraftInputInvalid) => Effect.fail(storage(error.message, error.hint)),
        DraftLimitReached: (error: DraftLimitReached) =>
          Effect.fail(storage(`the page body could not be created: ${error.drafts} drafts already exist, the limit is ${error.limit}`, error.hint)),
      }),
    )

/**
 * The drafts errors a body removal can hit, all reported as storage failures: a removal has no page text to be too
 * large or too small, and a body that is already gone is not a removal failure.
 */
const mapRemovalErrors =
  (pageId: string) =>
  <A, R>(effect: Effect.Effect<A, DraftError | InvokeError, R>): Effect.Effect<A | void, SpacesStorageFailure | InvokeError, R> =>
    effect.pipe(
      Effect.catchTags({
        // Already gone: the rows still have to go, and the log says why no body was removed.
        DraftNotFound: () => Effect.logDebug('spaces: a page body was already gone; removing its rows only'),
        DraftTooLarge: (error: DraftTooLarge) =>
          Effect.fail(storage(`the body of page ${pageId} is ${error.characters} characters, over its ${error.limit} limit`, error.hint)),
        DraftStorageFailure: (error: DraftStorageFailure) => Effect.fail(storage(error.message, error.hint)),
        DraftInputInvalid: (error: DraftInputInvalid) => Effect.fail(storage(error.message, error.hint)),
        DraftLimitReached: (error: DraftLimitReached) =>
          Effect.fail(storage(`the body of page ${pageId} could not be removed: ${error.drafts} drafts exist, the limit is ${error.limit}`, error.hint)),
      }),
    )

/** Marks the draft update this plugin sends, so the human checkpoint below does not write a second revision for it. */
const asAgentEdit = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.provideService(effect, AgentPageEdit, true)

const pageView = (input: {
  readonly page: PageSummary
  readonly text: string
  readonly version: number
  readonly rev: number
  readonly maxChars?: number | undefined
}): PageView => {
  const capped = input.maxChars !== undefined && input.text.length > input.maxChars
  return {
    page: input.page,
    text: capped && input.maxChars !== undefined ? input.text.slice(0, input.maxChars) : input.text,
    version: input.version,
    rev: input.rev,
    truncated: capped,
  }
}

const toNode = (page: PageSummary) => ({ id: page.id, parentId: page.parentId, slug: page.slug, title: page.title, path: page.path })

export const makeSpacesPlugin = (options: SpacesOptions = {}) =>
  definePlugin({
    id: 'spaces',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(SpacesOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'spaces', migrations })
      const store = makeStore({ sql, bounds: boundsOf(settings) })
      const checkpointSeconds = settings.checkpointSeconds ?? defaultsOf.checkpointSeconds
      /** Which page a draft holds, cached with a negative entry so an ordinary draft costs no read per keystroke. */
      const pageOfDraft = new Map<string, string | null>()
      /** The newest revision per page this process wrote or read, so the checkpoint decision never reads storage. */
      const lastRevision = new Map<string, { readonly at: number; readonly author: string }>()

      const authorOf = Effect.map(CurrentInvocation, invocation => invocation.participant.id)

      const spaceOf = (ref: string): Effect.Effect<SpaceSummary, SpaceNotFound | SpacesStorageFailure> =>
        Effect.gen(function* () {
          const space = yield* store.space(ref)
          if (space !== undefined) return space
          return yield* Effect.fail(
            new SpaceNotFound({
              space: ref,
              hint: 'list the spaces with spaces.list; create one with spaces.create { title: "…", scope: { kind: "thread", ref: "<thread>" } }',
            }),
          )
        })

      const pageOf = (address: string): Effect.Effect<PageSummary, PageNotFound | SpacesStorageFailure> =>
        Effect.gen(function* () {
          const direct = yield* store.page(address)
          if (direct !== undefined) return direct
          const space = yield* store.space(address.split('/')[0] ?? '')
          if (space === undefined)
            return yield* Effect.fail(
              new PageNotFound({
                page: address,
                hint: `no space or page at \`${address}\`. List the spaces with spaces.list, then the tree with spaces.get { space: "<slug>" }`,
              }),
            )
          const pages = yield* store.pages(space)
          const resolved = PageAddresses.resolvePage({ page: address, pages: pages.map(toNode) })
          if (Result.isFailure(resolved)) return yield* Effect.fail(resolved.failure)
          const found = pages.find(page => page.id === resolved.success.id)
          if (found === undefined)
            return yield* Effect.fail(
              new PageNotFound({ page: address, hint: `\`${address}\` resolved to a page that is no longer there; read the tree again` }),
            )
          return found
        })

      /** The page body as a drafts document: its text, its CRDT state and its log position. */
      const bodyOf = (page: PageSummary) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          return yield* kernel.invoke(draftsGet, { draftId: page.draftId }).pipe(mapDraftErrors(page.id))
        })

      const forgetPage = (page: PageSummary) => {
        pageOfDraft.delete(page.draftId)
        lastRevision.delete(page.id)
      }

      /**
       * Applies `after` as one Yjs delta and records the revision it produced. The revision stores the text the draft
       * holds after the merge, so a concurrent human edit is in the history instead of being papered over.
       */
      const applyPageText = (input: {
        readonly page: PageSummary
        readonly after: string
        readonly kind: RevisionKind
        readonly maxChars?: number | undefined
      }): Effect.Effect<PageView, PageTooLarge | SpacesStorageFailure | SpacesDependencyMissing | InvokeError, Kernel> =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const draft = yield* bodyOf(input.page)
          const crdt = yield* SpaceDocuments.load()
          const delta = crdt.delta({ state: draft.state, current: draft.text, after: input.after })
          if (Result.isFailure(delta)) return yield* Effect.fail(delta.failure)
          if (Option.isSome(delta.success))
            yield* asAgentEdit(kernel.invoke(draftsUpdate, { draftId: input.page.draftId, update: delta.success.value })).pipe(mapDraftErrors(input.page.id))
          // A person's delta may have landed between the read and the update: the history stores what the draft holds now.
          const merged = yield* bodyOf(input.page)
          const at = yield* Clock.currentTimeMillis
          const author = yield* authorOf
          const revision = yield* store.appendRevision({ pageId: input.page.id, at, author, kind: input.kind, text: merged.text })
          lastRevision.set(input.page.id, { at: revision.at, author: revision.author })
          const page = (yield* store.page(input.page.id)) ?? input.page
          return pageView({ page, text: merged.text, version: merged.seq, rev: revision.rev, maxChars: input.maxChars })
        })

      /** The page and its newest revision, the shape a read returns. */
      const readView = (page: PageSummary, maxChars?: number) =>
        Effect.gen(function* () {
          const draft = yield* bodyOf(page)
          const newest = yield* store.newestRevision(page.id)
          if (newest !== undefined) lastRevision.set(page.id, { at: newest.at, author: newest.author })
          return pageView({ page, text: draft.text, version: draft.seq, rev: newest?.rev ?? 0, maxChars })
        })

      const pageIdForDraft = (draftId: string): Effect.Effect<string | null, SpacesStorageFailure> =>
        Effect.gen(function* () {
          const cached = pageOfDraft.get(draftId)
          if (cached !== undefined) return cached
          const page = yield* store.pageOfDraft(draftId)
          const pageId = page?.id ?? null
          pageOfDraft.set(draftId, pageId)
          return pageId
        })

      /**
       * A person's edit reaches a page body through `drafts.update`, whatever the editor: this checkpoint turns it into a
       * revision at most every `checkpointSeconds`, or at once when the author changed. It decides from memory before any
       * read, so a keystroke costs two map lookups; a failed checkpoint logs a warning and never fails the person's edit,
       * which the draft already holds.
       */
      const checkpoint = contribute(draftsUpdate).observe({
        name: 'page-checkpoints',
        tap: event =>
          Effect.gen(function* () {
            if (event._tag !== 'Succeeded') return
            if (yield* AgentPageEdit) return
            const pageId = yield* pageIdForDraft(event.input.draftId)
            if (pageId === null) return
            const at = yield* Clock.currentTimeMillis
            const author = yield* authorOf
            const last = lastRevision.get(pageId) ?? (yield* store.newestRevision(pageId))
            if (!checkpointDue({ now: at, last, author, checkpointSeconds })) return
            const kernel = yield* Kernel
            const draft = yield* kernel.invoke(draftsGet, { draftId: event.input.draftId })
            const revision = yield* store.appendRevision({ pageId, at, author, kind: 'human', text: draft.text })
            lastRevision.set(pageId, { at: revision.at, author: revision.author })
            pageOfDraft.set(event.input.draftId, pageId)
          }).pipe(
            Effect.catchTags({
              // The page or its draft went away between the edit and the checkpoint: there is nothing to keep.
              DraftNotFound: () => Effect.logDebug('spaces: a checkpoint arrived after its page was removed'),
              DraftStorageFailure: error => Effect.logWarning('spaces: a page checkpoint could not read the body; the edit is still in the draft', error),
              SpacesStorageFailure: error => Effect.logWarning('spaces: a page checkpoint was not written; the edit is still in the draft', error),
            }),
            // Anything else is a defect, not a reason to fail the person's edit: the kernel reports failed observers.
            Effect.orDie,
          ),
      })

      const spaceOfPage = (page: PageSummary) => spaceOf(page.spaceId)

      return [
        contribute(spacesCreate).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const at = yield* Clock.currentTimeMillis
              const author = yield* authorOf
              const slug = PageAddresses.uniqueSlug(PageAddresses.slugOf(input.title), yield* store.slugs())
              const scope: SpaceScopeSummary = { kind: input.scope.kind, ref: input.scope.kind === 'team' ? null : input.scope.ref }
              const space = yield* store.insertSpace({ id: crypto.randomUUID(), slug, title: input.title, scope, createdBy: author, at })
              return { space }
            }),
        }),
        contribute(spacesList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.map(store.list({ kind: input.scope?.kind, ref: input.scope?.kind === 'team' ? undefined : input.scope?.ref }), spaces => ({ spaces })),
        }),
        contribute(spacesGet).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const space = yield* spaceOf(input.space)
              return { space, pages: yield* store.pages(space) }
            }),
        }),
        contribute(spacesRemove).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const space = yield* spaceOf(input.space)
              const pages = yield* store.pages(space)
              const kernel = yield* Kernel
              // Bodies first: a failed removal leaves the tree as it was, never pages whose body has already gone.
              yield* Effect.forEach(pages, page => kernel.invoke(draftsRemove, { draftId: page.draftId, confirm: true }).pipe(mapRemovalErrors(page.id)), {
                discard: true,
                concurrency: 1,
              })
              yield* store.deleteTree(space.id)
              for (const page of pages) forgetPage(page)
              return { removed: space, pages: pages.length }
            }),
        }),
        contribute(spacesPageCreate).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const at = yield* Clock.currentTimeMillis
              const author = yield* authorOf
              const space = yield* spaceOf(input.space)
              const parent = input.parent === undefined ? undefined : yield* pageOf(input.parent)
              if (parent !== undefined && parent.spaceId !== space.id)
                return yield* Effect.fail(
                  new PageNotFound({
                    page: input.parent ?? '',
                    hint: `the parent page is in another space; a page can only be created inside \`${space.slug}\``,
                  }),
                )
              const pages = yield* store.pageCount()
              if (pages >= boundsOf(settings).maxPages)
                return yield* Effect.fail(
                  new PageLimitReached({
                    pages,
                    limit: boundsOf(settings).maxPages,
                    hint: 'remove a page with spaces.page.remove (confirm: true), or raise plugins.builtin.spaces.config.maxPages',
                  }),
                )
              const parentId = parent?.id ?? null
              const slug = PageAddresses.uniqueSlug(PageAddresses.slugOf(input.title), yield* store.siblingSlugs({ spaceId: space.id, parentId }))
              const position = yield* store.nextPosition({ spaceId: space.id, parentId })
              const text = input.text ?? ''
              const kernel = yield* Kernel
              const scopeRef = space.scope.ref
              const draftInput =
                space.scope.kind === 'thread' && scopeRef !== null
                  ? { title: input.title, text, owner: 'spaces' as const, thread: scopeRef }
                  : space.scope.kind === 'project' && scopeRef !== null
                    ? { title: input.title, text, owner: 'spaces' as const, project: scopeRef }
                    : { title: input.title, text, owner: 'spaces' as const }
              const draft = yield* kernel.invoke(draftsCreate, draftInput).pipe(mapDraftErrors('new page'))
              const id = crypto.randomUUID()
              yield* store
                .insertPage({ id, spaceId: space.id, parentId, slug, title: input.title, position, draftId: draft.draft.id, text, createdBy: author, at })
                .pipe(
                  // The row carries the draft id, so a draft whose page was never written would be a body nothing owns.
                  Effect.tapError(() => Effect.ignore(kernel.invoke(draftsRemove, { draftId: draft.draft.id, confirm: true }))),
                )
              const revision = yield* store.appendRevision({ pageId: id, at, author, kind: 'agent', text })
              lastRevision.set(id, { at: revision.at, author: revision.author })
              const page = yield* store.page(id)
              if (page === undefined)
                return yield* Effect.fail(
                  storage(
                    `page ${id} was written but cannot be read back`,
                    'read the tree with spaces.get; if it is missing, remove the space and create it again',
                  ),
                )
              return pageView({ page, text, version: 0, rev: revision.rev })
            }),
        }),
        contribute(spacesPageRead).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              return yield* readView(yield* pageOf(input.page), input.maxChars)
            }),
        }),
        contribute(spacesPageWrite).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const page = yield* pageOf(input.page)
              const draft = yield* bodyOf(page)
              if (draft.seq !== input.baseVersion)
                return yield* Effect.fail(
                  new PageChangedSinceRead({
                    page: page.path,
                    expected: input.baseVersion,
                    actual: draft.seq,
                    hint: 'read the page again with spaces.page.read and pass the version it returns; nothing was written',
                  }),
                )
              return yield* applyPageText({ page, after: input.text, kind: 'agent' })
            }),
        }),
        contribute(spacesPageAppend).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const page = yield* pageOf(input.page)
              const draft = yield* bodyOf(page)
              const appended = PageText.append({ text: draft.text, add: input.text, under: input.under })
              if (Result.isFailure(appended)) return yield* Effect.fail(appended.failure)
              return yield* applyPageText({ page, after: appended.success, kind: 'agent' })
            }),
        }),
        contribute(spacesPagePatch).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const page = yield* pageOf(input.page)
              const draft = yield* bodyOf(page)
              const patched = PageText.patch({ text: draft.text, edits: input.edits })
              if (Result.isFailure(patched)) return yield* Effect.fail(patched.failure)
              return yield* applyPageText({ page, after: patched.success, kind: 'agent' })
            }),
        }),
        contribute(spacesPageHistory).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const page = yield* pageOf(input.page)
              const revisions = yield* store.revisions({ pageId: page.id, limit: input.limit ?? defaultHistoryLimit })
              return { page, revisions }
            }),
        }),
        contribute(spacesPageRestore).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const page = yield* pageOf(input.page)
              const revision = yield* store.revision({ pageId: page.id, rev: input.rev })
              if (revision === undefined)
                return yield* Effect.fail(
                  new RevisionNotFound({
                    page: page.path,
                    rev: input.rev,
                    hint: 'list the revisions with spaces.page.history; an old revision may have been dropped by plugins.builtin.spaces.config.maxRevisionsPerPage',
                  }),
                )
              const draft = yield* bodyOf(page)
              const target = PageText.restoreTarget({ current: draft.text, revision: revision.text })
              return yield* applyPageText({ page, after: target.text, kind: 'restore' })
            }),
        }),
        contribute(spacesPageRemove).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const page = yield* pageOf(input.page)
              const subtree = yield* store.subtree(page.id)
              const kernel = yield* Kernel
              yield* Effect.forEach(subtree, each => kernel.invoke(draftsRemove, { draftId: each.draftId, confirm: true }).pipe(mapRemovalErrors(each.id)), {
                discard: true,
                concurrency: 1,
              })
              yield* store.deletePages(subtree.map(each => each.id))
              for (const each of subtree) forgetPage(each)
              return { removed: page, pages: subtree.length }
            }),
        }),
        contribute(spacesPageMove).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const at = yield* Clock.currentTimeMillis
              const page = yield* pageOf(input.page)
              const space = yield* spaceOfPage(page)
              const parent = input.parent === undefined ? undefined : yield* pageOf(input.parent)
              if (parent !== undefined && parent.spaceId !== page.spaceId)
                return yield* Effect.fail(
                  new PageNotFound({ page: input.parent ?? '', hint: `a page can only move inside its own space (\`${space.slug}\`); nothing changed` }),
                )
              if (parent?.id === page.id)
                return yield* Effect.fail(
                  new SpacesInputInvalid({
                    message: 'a page cannot be its own parent',
                    hint: 'pass the page to move under, or omit parent to move it to the root; nothing changed',
                  }),
                )
              const subtree = yield* store.subtree(page.id)
              if (parent !== undefined && subtree.some(each => each.id === parent.id))
                return yield* Effect.fail(
                  new SpacesInputInvalid({
                    message: 'a page cannot move under itself or one of its own pages',
                    hint: 'pick a page outside the moved subtree; the tree is unchanged',
                  }),
                )
              const parentId = parent?.id ?? null
              const siblings = (yield* store.siblingSlugs({ spaceId: page.spaceId, parentId })).filter(slug => slug !== page.slug)
              const slug = PageAddresses.uniqueSlug(page.slug, siblings)
              const position = yield* store.nextPosition({ spaceId: page.spaceId, parentId })
              yield* store.updatePage({ id: page.id, parentId, slug, position, at })
              const moved = yield* store.page(page.id)
              if (moved === undefined)
                return yield* Effect.fail(
                  storage(`page ${page.id} was moved but cannot be read back`, 'read the tree with spaces.get; the move may not have applied'),
                )
              return { page: moved }
            }),
        }),
        contribute(spacesPageRename).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              yield* requireDrafts
              const at = yield* Clock.currentTimeMillis
              const page = yield* pageOf(input.page)
              yield* store.updatePage({ id: page.id, title: input.title, at })
              const renamed = yield* store.page(page.id)
              if (renamed === undefined)
                return yield* Effect.fail(
                  storage(`page ${page.id} was renamed but cannot be read back`, 'read the tree with spaces.get; the rename may not have applied'),
                )
              return { page: renamed }
            }),
        }),
        contribute(spacesScopeOf).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const space =
                input.page !== undefined
                  ? yield* spaceOfPage(yield* pageOf(input.page))
                  : input.spaceId !== undefined
                    ? yield* spaceOf(input.spaceId)
                    : yield* Effect.fail(
                        new SpacesInputInvalid({
                          message: 'name a page or a space',
                          hint: 'pass `page` (a page path or uuid) or `spaceId`; members calls this with one of them',
                        }),
                      )
              return { thread: space.scope.kind === 'thread' ? space.scope.ref : null, project: space.scope.kind === 'project' ? space.scope.ref : null }
            }),
        }),
        whenLoaded(checkpoint),
        whenLoaded(exposures),
      ]
    }),
  })

/** The spaces plugin with every bound at its default. */
export const spacesPlugin = makeSpacesPlugin()
