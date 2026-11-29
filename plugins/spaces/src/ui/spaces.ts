import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import {
  PageRevision,
  PageSummary,
  SpaceSummary,
  spacesGet,
  spacesList,
  spacesPageHistory,
  spacesPageRead,
  spacesPageRestore,
  spacesPageWrite,
} from '../contracts.ts'

/**
 * The Spaces panel (`plans/work/plugin-ui.md`, chunk L10): the spaces of this installation, one space's page tree, the
 * text of one page, an edit box that saves it, and the history sheet that rewinds it.
 *
 * An Effect UI island (`effect-ui/island.ts`), contributed by the plugin's own `ui-metadata.ts`: a space is a tree of
 * Markdown pages that people and agents edit, so every read and write here is one of the plugin's operations and nothing
 * in `apps/web` learns what a page is.
 *
 * Three rules this view keeps, because they are what a page is:
 *
 * 1. **A body is text, never HTML.** The read draws as one `<pre>` (escaped by the HTML builder) and the edit box is a
 *    `textarea`, so Markdown — and any HTML a page holds — stays characters, not markup. There is no rendered preview.
 * 2. **A save carries the version its read returned.** `spaces.page.write` takes `baseVersion`: when the page moved since
 *    (another editor, an agent's append), the write is refused and the panel says the page changed, instead of quietly
 *    overwriting whoever wrote. A refusal changes nothing, so the reader re-reads and saves on top.
 * 3. **A rewind asks first.** `spaces.page.restore` applies an old revision as a new edit, so the sheet names the
 *    revision and waits for a second press; nothing rewinds on one click.
 *
 * Media is a page's own Markdown (`![alt](artifact:sha256:…)`): this panel draws the body as text and fetches no bytes,
 * an attach button is out of this chunk, and so is live co-editing through drafts.
 */

/** The tag of an operation error, without decoding the whole union: a conflict is the one failure the panel names. */
const tagOf = (error: unknown): string => {
  const decoded = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }))(error)
  return decoded._tag === 'Some' ? decoded.value._tag : ''
}

/** What a refused save says: the page moved, so the panel asks for a read instead of overwriting. */
export const conflictNote = 'The page changed since you opened it: read it again, then save your text on top of the newer one.'

export const SpacesMessage = UiSchema.TaggedEnum({
  LoadedSpaces: { spaces: Schema.Array(SpaceSummary) },
  LoadedTree: { space: SpaceSummary, pages: Schema.Array(PageSummary) },
  OpenedPage: { page: PageSummary, text: Schema.String, version: Schema.Int, rev: Schema.Int },
  TypedDraft: { value: Schema.String },
  ClickedSave: {},
  Saved: { text: Schema.String, version: Schema.Int, rev: Schema.Int },
  /** `PageChangedSinceRead`: another edit landed after the read whose version this save carried. */
  Conflict: { message: Schema.String },
  ClickedHistory: {},
  LoadedHistory: { revisions: Schema.Array(PageRevision) },
  ClosedHistory: {},
  ClickedRestore: { rev: Schema.Int },
  CancelledRestore: {},
  ClickedRestoreConfirmed: {},
  Restored: { text: Schema.String, rev: Schema.Int },
  Failed: { message: Schema.String },
  ClickedSpace: { space: Schema.String },
  ClickedOpen: { page: Schema.String },
})

/**
 * What a refused write becomes: `PageChangedSinceRead` is the conflict the panel names (the text is unchanged and the
 * reader re-reads), and every other failure is its own line.
 */
export const saveOutcome = (error: unknown): typeof SpacesMessage.Type =>
  tagOf(error) === 'PageChangedSinceRead' ? SpacesMessage.Conflict({ message: conflictNote }) : SpacesMessage.Failed({ message: describeError(error) })

/** Every space this installation holds, newest first (`spaces.list`). */
export class LoadSpaces extends Command.Service<LoadSpaces>()('spaces-island/LoadSpaces', {
  args: {},
  success: SpacesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(spacesList, {}).pipe(
          Effect.match({
            onSuccess: result => SpacesMessage.LoadedSpaces({ spaces: result.spaces }),
            onFailure: error => SpacesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** One space and its whole tree (`spaces.get`): every path the tree draws, without any body. */
export class LoadTree extends Command.Service<LoadTree>()('spaces-island/LoadTree', {
  args: { space: Schema.String },
  success: SpacesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ space }: { readonly space: string }) =>
        client.invoke(spacesGet, { space }).pipe(
          Effect.match({
            onSuccess: result => SpacesMessage.LoadedTree({ space: result.space, pages: result.pages }),
            onFailure: error => SpacesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** One page's body (`spaces.page.read`), with the `version` the save below must pass back. */
export class OpenPage extends Command.Service<OpenPage>()('spaces-island/OpenPage', {
  args: { page: Schema.String },
  success: SpacesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ page }: { readonly page: string }) =>
        client.invoke(spacesPageRead, { page }).pipe(
          Effect.match({
            onSuccess: read => SpacesMessage.OpenedPage({ page: read.page, text: read.text, version: read.version, rev: read.rev }),
            onFailure: error => SpacesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The whole body of a page, written against the version its read returned (`spaces.page.write`). */
export class SavePage extends Command.Service<SavePage>()('spaces-island/SavePage', {
  args: { page: Schema.String, text: Schema.String, baseVersion: Schema.Int },
  success: SpacesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ page, text, baseVersion }: { readonly page: string; readonly text: string; readonly baseVersion: number }) =>
        client.invoke(spacesPageWrite, { page, text, baseVersion }).pipe(
          Effect.match({
            onSuccess: written => SpacesMessage.Saved({ text: written.text, version: written.version, rev: written.rev }),
            onFailure: saveOutcome,
          }),
        )
    }),
  )
}

/** A page's revisions, newest first (`spaces.page.history`): what the sheet below rewinds. */
export class LoadHistory extends Command.Service<LoadHistory>()('spaces-island/LoadHistory', {
  args: { page: Schema.String },
  success: SpacesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ page }: { readonly page: string }) =>
        client.invoke(spacesPageHistory, { page }).pipe(
          Effect.match({
            onSuccess: history => SpacesMessage.LoadedHistory({ revisions: history.revisions }),
            onFailure: error => SpacesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** One revision applied again as a new edit (`spaces.page.restore`): only after the sheet's second press. */
export class RestorePage extends Command.Service<RestorePage>()('spaces-island/RestorePage', {
  args: { page: Schema.String, rev: Schema.Int },
  success: SpacesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ page, rev }: { readonly page: string; readonly rev: number }) =>
        client.invoke(spacesPageRestore, { page, rev }).pipe(
          Effect.match({
            onSuccess: view => SpacesMessage.Restored({ text: view.text, rev: view.rev }),
            onFailure: error => SpacesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  spaces: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5 }),
  tree: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  /** A tree row is the whole pressable line; its own `padding-inline-start` carries the depth. */
  row: css.class({
    display: 'block',
    width: '100%',
    paddingBlock: 1,
    paddingInlineEnd: '1.75rem',
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    overflowWrap: 'anywhere',
    _hover: { backgroundColor: 'bg-hover' },
    '&[data-open="true"]': { backgroundColor: 'bg-hover' },
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  page: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'xs', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  /** The body as characters: monospace, wrapped, never interpreted. */
  body: css.class({
    margin: 0,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    fontFamily: 'mono',
    fontSize: 'sm',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  editor: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  textarea: css.class({
    minHeight: '160px',
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'sm',
  }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  sheet: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  revisions: css.class({ margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 0.5, listStyle: 'none' }),
  revision: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }),
  confirm: css.class({ display: 'flex', flexDirection: 'column', gap: 1, color: 'fg', fontSize: 'sm' }),
}

const SpacesModel = Schema.Struct({
  spaces: Schema.Array(SpaceSummary),
  /** The space the tree belongs to; `''` until one is picked. */
  spaceId: Schema.String,
  pages: Schema.Array(PageSummary),
  /** The page whose body is open; `''` until one is opened. */
  pageId: Schema.String,
  /** The body as the last read or write returned it: what the edit box started from. */
  text: Schema.String,
  /** What the edit box holds, kept in this instance alone. */
  draft: Schema.String,
  /** The log position the read returned: `spaces.page.write`'s `baseVersion`. */
  version: Schema.Int,
  rev: Schema.Int,
  history: Schema.Array(PageRevision),
  historyOpen: Schema.Boolean,
  /** The revision whose restore waits for a second press, or null while none does. */
  confirmRev: Schema.NullOr(Schema.Int),
  conflict: Schema.String,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type SpacesModel = typeof SpacesModel.Type

const SpacesDef = Html.component({ name: 'Spaces', model: SpacesModel, message: SpacesMessage, events: IslandEvents })

/** `2026-11-29 14:02` in UTC: the same instant in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** One tree line: the page and how deep it sits, so a child's line is indented under its parent's. */
interface TreeRow {
  readonly page: PageSummary
  readonly depth: number
}

/**
 * The pages in tree order: each root first, its children under it, each level deeper. A page whose parent is missing
 * (removed elsewhere since the read) still draws, at the root of its own line, so no page disappears from the tree.
 */
const treeRows = (pages: ReadonlyArray<PageSummary>): ReadonlyArray<TreeRow> => {
  const byParent = new Map<string | null, Array<PageSummary>>()
  for (const page of pages) {
    const siblings = byParent.get(page.parentId) ?? []
    siblings.push(page)
    byParent.set(page.parentId, siblings)
  }
  for (const siblings of byParent.values()) siblings.sort((left, right) => left.position - right.position)
  const rows: Array<TreeRow> = []
  const walk = (parentId: string | null, depth: number): void => {
    for (const page of byParent.get(parentId) ?? []) {
      rows.push({ page, depth })
      walk(page.id, depth + 1)
    }
  }
  walk(null, 0)
  const drawn = new Set(rows.map(row => row.page.id))
  for (const page of pages) if (!drawn.has(page.id)) rows.push({ page, depth: 0 })
  return rows
}

/** The space a title names, for the tree's one heading. */
const spaceOf = (model: SpacesModel): SpaceSummary | undefined => model.spaces.find(space => space.id === model.spaceId)

/** The page whose body is open, or undefined when none is. */
const openPage = (model: SpacesModel): PageSummary | undefined => model.pages.find(page => page.id === model.pageId)

/** Where a line's text starts: one step per level, so a child reads under its parent. */
const indent = (depth: number): string => `padding-inline-start: ${1.75 + depth * 1.5}rem`

/** One tree line: the page's title, indented by its depth, pressed to read its body. */
const pageRow = SpacesDef.fragment((h, model: SpacesModel, row: TreeRow) =>
  h.li
    .key(row.page.id)
    .attr('data-page', row.page.path)
    .attr('data-page-depth', String(row.depth))
    .children(
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SpacesMessage.ClickedOpen({ page: row.page.path }) })
        .attr('data-page-open', row.page.path)
        .attr('data-open', String(row.page.id === model.pageId))
        .attr('style', indent(row.depth))
        .class(styles.row)
        .children(row.page.title),
    ),
)

/** One revision of the sheet: when, who, which kind, and the press that starts its rewind. */
const revisionRow = SpacesDef.fragment((h, model: SpacesModel, revision: PageRevision) =>
  h.li
    .key(String(revision.rev))
    .attr('data-revision', String(revision.rev))
    .class(styles.revision)
    .children(
      h.span.class(styles.facts).children(`rev ${revision.rev} · ${revision.kind} · ${revision.author} · ${moment(revision.at)}`),
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SpacesMessage.ClickedRestore({ rev: revision.rev }) })
        .attr('data-revision-restore', String(revision.rev))
        .attr('aria-label', `Restore revision ${revision.rev}`)
        .class(buttonClasses.secondarySm)
        .children('Restore'),
    ),
)

/** The history sheet: the revisions of the open page, and the confirm a rewind waits for. */
const historySheet = SpacesDef.fragment((h, model: SpacesModel) =>
  h.div
    .attr('data-page-history', '')
    .class(styles.sheet)
    .children(
      h.p.class(settingsNote).children('Revisions of this page, newest first. A restore applies that text as a new revision; nothing is erased.'),
      model.history.length === 0
        ? h.p.attr('data-history-empty', '').class(settingsNote).children('This page has no revision yet.')
        : h.ul
            .attr('data-history-list', '')
            .class(styles.revisions)
            .children(...model.history.map(revision => revisionRow(h, model, revision))),
      model.confirmRev === null
        ? []
        : h.div
            .attr('data-restore-confirm', String(model.confirmRev))
            .class(styles.confirm)
            .children(
              h.p
                .class(settingsNote)
                .children(
                  `Restore revision ${model.confirmRev}? The page's text becomes that revision as a new edit, and anyone reading it now sees the rewind.`,
                ),
              h.div.class(styles.actions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SpacesMessage.ClickedRestoreConfirmed() })
                  .attr('data-restore-confirm-yes', String(model.confirmRev))
                  .class(buttonClasses.primarySm)
                  .children(`Restore revision ${model.confirmRev}`),
                Button(h, { props: { type: 'button' }, onPress: SpacesMessage.CancelledRestore() })
                  .attr('data-restore-cancel', '')
                  .class(buttonClasses.secondarySm)
                  .children('Cancel'),
              ),
            ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: SpacesMessage.ClosedHistory() })
          .attr('data-history-close', '')
          .class(buttonClasses.secondarySm)
          .children('Close history'),
      ),
    ),
)

/** The open page: its text as one escaped block, the edit box, and the two actions that change it. */
const pageView = SpacesDef.fragment((h, model: SpacesModel, page: PageSummary) =>
  h.div
    .attr('data-spaces-page', page.path)
    .class(styles.page)
    .children(
      h.div.class(styles.head).children(h.h2.class(styles.title).children(page.title), h.span.class(styles.facts).children(page.path)),
      h.pre.attr('data-page-text', '').class(styles.body).children(model.text),
      h.label.class(styles.editor).children(
        'Page text',
        h.textarea
          .attr('data-page-draft', '')
          .attr('aria-label', `The text of ${page.title}`)
          .attr('rows', '12')
          .class(styles.textarea)
          .value(model.draft)
          .on('input', ({ value }) => SpacesMessage.TypedDraft({ value })),
      ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SpacesMessage.ClickedSave() })
          .attr('data-page-save', '')
          .class(buttonClasses.primarySm)
          .children('Save'),
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SpacesMessage.ClickedHistory() })
          .attr('data-page-history-open', '')
          .class(buttonClasses.secondarySm)
          .children('History'),
      ),
      model.conflict === '' ? [] : h.p.attr('data-page-conflict', '').attr('role', 'alert').class(inlineError).children(model.conflict),
      model.historyOpen ? historySheet(h, model) : [],
    ),
)

export const SpacesNoDeps = SpacesDef.make({
  init: $ =>
    $.set({
      spaces: [],
      spaceId: '',
      pages: [],
      pageId: '',
      text: '',
      draft: '',
      version: 0,
      rev: 0,
      history: [],
      historyOpen: false,
      confirmRev: null,
      conflict: '',
      notice: '',
      error: '',
      busy: false,
    }).run(LoadSpaces.make()),
  update: {
    LoadedSpaces: ($, { spaces }) => {
      // The newest space opens its tree at once: a panel that asks for a second press to show anything is a dead screen.
      const first = spaces[0]
      return first === undefined
        ? $.evolve({ spaces: [], busy: false })
        : $.evolve({ spaces: [...spaces], spaceId: first.id, busy: true }).run(LoadTree.make({ space: first.id }))
    },
    LoadedTree: ($, { space, pages }) => $.evolve({ spaceId: space.id, pages: [...pages], pageId: '', busy: false, error: '' }),
    OpenedPage: ($, { page, text, version, rev }) =>
      $.evolve({
        pageId: page.id,
        text,
        draft: text,
        version,
        rev,
        busy: false,
        historyOpen: false,
        history: [],
        confirmRev: null,
        conflict: '',
        notice: '',
        error: '',
      }),
    TypedDraft: ($, { value }) => $.evolve({ draft: value }),
    ClickedSave: $ => {
      const page = openPage($.model)
      return page === undefined
        ? $.evolve({ error: 'Open a page before saving: a save carries the version its read returned.' })
        : $.evolve({ busy: true, error: '', conflict: '' }).run(SavePage.make({ page: page.path, text: $.model.draft, baseVersion: $.model.version }))
    },
    Saved: ($, { text, version, rev }) =>
      $.evolve({ text, draft: text, version, rev, busy: false, conflict: '', notice: `Saved: the page is at revision ${rev}.` }),
    Conflict: ($, { message }) => $.evolve({ busy: false, conflict: message }),
    ClickedHistory: $ => {
      const page = openPage($.model)
      return page === undefined
        ? $.evolve({ error: 'Open a page before reading its history.' })
        : $.evolve({ busy: true, historyOpen: true, confirmRev: null, error: '' }).run(LoadHistory.make({ page: page.path }))
    },
    LoadedHistory: ($, { revisions }) => $.evolve({ history: [...revisions], busy: false }),
    ClosedHistory: $ => $.evolve({ historyOpen: false, confirmRev: null }),
    ClickedRestore: ($, { rev }) => $.evolve({ confirmRev: rev }),
    CancelledRestore: $ => $.evolve({ confirmRev: null }),
    ClickedRestoreConfirmed: $ => {
      const page = openPage($.model)
      const rev = $.model.confirmRev
      return page === undefined || rev === null
        ? $.evolve({ confirmRev: null, error: 'Open a page and pick a revision before restoring one.' })
        : $.evolve({ busy: true, error: '' }).run(RestorePage.make({ page: page.path, rev }))
    },
    Restored: ($, { text, rev }) =>
      $.evolve({ text, draft: text, rev, busy: false, confirmRev: null, notice: `Restored: revision ${rev} carries the old text as a new edit.` }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ClickedSpace: ($, { space }) =>
      $.evolve({ spaceId: space, pages: [], pageId: '', text: '', draft: '', conflict: '', notice: '', error: '', busy: true }).run(LoadTree.make({ space })),
    ClickedOpen: ($, { page }) => $.evolve({ busy: true, error: '', conflict: '' }).run(OpenPage.make({ page })),
  },
  view: (h, model) => {
    const space = spaceOf(model)
    const page = openPage(model)
    return h.section
      .attr('id', 'spaces-panel')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === ''
          ? h.p.attr('id', 'spaces-error').attr('data-spaces-error', '')
          : h.p.attr('id', 'spaces-error').attr('data-spaces-error', '').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === ''
          ? []
          : h.p.attr('id', 'spaces-notice').attr('data-spaces-notice', '').attr('role', 'status').class(settingsNote).children(model.notice),
        model.spaces.length === 0
          ? h.p
              .attr('data-spaces-empty', '')
              .class(settingsNote)
              .children('No space yet: `mao spaces create "Launch" --team` makes one on the host, and its pages appear here.')
          : h.div
              .attr('data-spaces-list', '')
              .class(styles.spaces)
              .children(
                ...model.spaces.map(entry =>
                  Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SpacesMessage.ClickedSpace({ space: entry.id }) })
                    .attr('data-space', entry.id)
                    .attr('aria-pressed', String(entry.id === model.spaceId))
                    .class(entry.id === model.spaceId ? buttonClasses.primarySm : buttonClasses.secondarySm)
                    .children(entry.title),
                ),
              ),
        space === undefined ? [] : h.p.class(settingsNote).children(`${space.slug} · ${model.pages.length} page(s) · ${space.scope.kind} scope`),
        model.pages.length === 0
          ? []
          : h.ul
              .attr('data-spaces-tree', '')
              .class(styles.tree)
              .children(...treeRows(model.pages).map(row => pageRow(h, model, row))),
        page === undefined ? [] : pageView(h, model, page),
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const SpacesEvents = IslandEvents

/** Spaces on Effect UI: its reads and writes all run through the page's connection. */
export const Spaces = SpacesNoDeps.pipe(
  Component.provide([LoadSpaces.layer, LoadTree.layer, OpenPage.layer, SavePage.layer, LoadHistory.layer, RestorePage.layer]),
)

export default { component: Spaces, events: SpacesEvents } satisfies IslandModule
