import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { memoryForget, memoryList, memoryNote, memorySearch, Note, NoteKind, noteKinds, NoteScope, noteScopes, SearchHit } from '@maocode/memory/contracts'
import { Effect, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { PageUrl } from '../../url-state.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

/**
 * The Memory section (`plans/ui-parity.md` §4.6): the stored notes newest first (`memory.list`), a ranked search over
 * them (`memory.search`), the note form (`memory.note`) and Forget behind a confirmation (`memory.forget`). An Effect UI
 * island (`effect-ui/island.ts`) opened as a Settings tab; it reads and writes through the page's connection.
 */

/** The notes one read asks for: newest first, bounded by what a settings list can show without its own paging. */
const listLimit = 50

export const MemoryMessage = UiSchema.TaggedEnum({
  Loaded: { notes: Schema.Array(Note) },
  Searched: { query: Schema.String, hits: Schema.Array(SearchHit) },
  SearchFailed: { query: Schema.String, message: Schema.String },
  Saved: { note: Note },
  Forgotten: { id: Schema.String, forgotten: Schema.Boolean },
  TypedQuery: { value: Schema.String },
  /** The address bar moved (Back or Forward): this search is the one it names now. */
  SearchedByUrl: { value: Schema.String },
  TypedText: { value: Schema.String },
  ChoseScope: { scope: NoteScope },
  ChoseKind: { kind: NoteKind },
  ClickedSearch: {},
  ClickedShowNewest: {},
  ClickedAdd: {},
  ClickedForget: { id: Schema.String },
  Cancelled: {},
  Confirmed: {},
  Failed: { message: Schema.String },
})

/** `memory.list`: the notes newest first, whatever scope they were filed from. */
export class LoadNotes extends Command.Service<LoadNotes>()('memory-island/LoadNotes', {
  args: {},
  success: MemoryMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(memoryList, { limit: listLimit }).pipe(
          Effect.match({
            onSuccess: notes => MemoryMessage.Loaded({ notes }),
            onFailure: error => MemoryMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `memory.search`: notes ranked by match quality, recency and kind; the score is kept so the row can say it. */
export class Search extends Command.Service<Search>()('memory-island/Search', {
  args: { query: Schema.String },
  success: MemoryMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ query }: { readonly query: string }) =>
        client.invoke(memorySearch, { query, limit: listLimit }).pipe(
          Effect.match({
            onSuccess: hits => MemoryMessage.Searched({ query, hits }),
            onFailure: error => MemoryMessage.SearchFailed({ query, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `memory.note`: one durable note, redacted before storage; the list is read again once it is saved. */
export class AddNote extends Command.Service<AddNote>()('memory-island/AddNote', {
  args: { scope: NoteScope, kind: NoteKind, text: Schema.String },
  success: MemoryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ scope, kind, text }: { readonly scope: NoteScope; readonly kind: NoteKind; readonly text: string }) =>
        client.invoke(memoryNote, { scope, kind, text }).pipe(
          Effect.match({
            onSuccess: note => MemoryMessage.Saved({ note }),
            onFailure: error => MemoryMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `memory.forget`: delete one note, confirmed first because nothing keeps a copy of it. */
export class Forget extends Command.Service<Forget>()('memory-island/Forget', {
  args: { id: Schema.String },
  success: MemoryMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(memoryForget, { id, confirm: true }).pipe(
          Effect.match({
            onSuccess: forgotten => MemoryMessage.Forgotten({ id: forgotten.id, forgotten: forgotten.forgotten }),
            onFailure: error => MemoryMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const pillBase = { paddingBlock: 0, $raw: { paddingInline: '7px' }, borderRadius: 'full', fontSize: '2xs', fontWeight: 'medium' } as const

const pills = {
  kind: css.class(pillBase, { backgroundColor: 'accent-subtle', color: 'accent-ink' }),
  scope: css.class(pillBase, { backgroundColor: 'bg-muted', color: 'fg-muted' }),
}

const styles = {
  search: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }),
  searchField: css.class({
    boxSizing: 'border-box',
    flex: '1 1 200px',
    minWidth: 0,
    minHeight: '32px',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    _focusVisible: { borderColor: 'accent' },
    phone: { minHeight: '44px' },
  }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  text: css.class({ margin: 0, fontSize: 'md', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  form: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  noteField: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '64px',
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    resize: 'vertical',
    _focusVisible: { borderColor: 'accent' },
  }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  choices: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }),
  choiceLabel: css.class({ flex: 'none', width: '52px', fontSize: 'sm', color: 'fg-muted' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  confirm: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'md',
  }),
}

const MemoryModel = Schema.Struct({
  notes: Schema.Array(Note),
  /** The search's hits; `null` shows the list instead, so a forgotten note leaves the search's answer behind. */
  hits: Schema.NullOr(Schema.Array(SearchHit)),
  query: Schema.String,
  asked: Schema.String,
  answered: Schema.String,
  text: Schema.String,
  scope: NoteScope,
  kind: NoteKind,
  /** The note whose removal waits for its confirmation; `null` when none does. */
  pending: Schema.NullOr(Schema.String),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type MemoryModel = typeof MemoryModel.Type
type MemoryMessageValue = typeof MemoryMessage.Type
type NoteRow = typeof Note.Type

const MemoryDef = Html.component({ name: 'Memory', model: MemoryModel, message: MemoryMessage, events: IslandEvents })

/** The shortest note `memory.note` accepts: a shorter one is refused as invalid input, so the button waits for it. */
const minNoteLength = 8

/** `2026-11-26 18:02` in UTC: one note's moment, the same in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

const factText = (note: NoteRow): string => {
  const parts = [note.scope, moment(note.createdAt)]
  if (note.tags.length > 0) parts.push(note.tags.join(', '))
  if (note.redactions > 0) parts.push(`${note.redactions} redaction(s)`)
  return parts.join(' · ')
}

/**
 * One note: its kind, its scope and moment, its text and the two facts a reader needs (tags, redactions). A search hit
 * carries its score as an attribute, not a number the row would have to explain: the ranking is the answer.
 */
const noteRowView = MemoryDef.fragment((h, model: MemoryModel, note: NoteRow, score: number | null) =>
  h.li
    .attr('data-note', note.id)
    .attrs(score === null ? {} : { 'data-search-hit': note.id, 'data-search-score': score.toFixed(2) })
    .class(styles.row)
    .children(
      h.div
        .class(styles.head)
        .children(
          h.span.class(pills.kind).attr('data-note-kind', note.kind).children(note.kind),
          h.span.class(pills.scope).attr('data-note-scope', note.scope).children(note.scope),
          h.span.class(styles.facts).children(factText(note)),
        ),
      h.p.class(styles.text).children(note.text),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: MemoryMessage.ClickedForget({ id: note.id }) })
          .attr('data-note-action', 'forget')
          .class(buttonClasses.danger)
          .children('Forget'),
      ),
    ),
)

/** Remove asks first: the note is deleted for good, and no read below brings it back. */
const confirmView = MemoryDef.fragment((h, id: string) =>
  h.div
    .attr('data-confirm-forget', id)
    .attr('role', 'alertdialog')
    .attr('aria-label', `Forget the note ${id}`)
    .class(styles.confirm)
    .children(
      h.p.class(settingsNote).children(`Forget ${id}? The note is deleted for good; nothing keeps a copy of it.`),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: MemoryMessage.Confirmed() })
          .attr('data-action', 'confirm')
          .class(buttonClasses.danger)
          .children('Forget'),
        Button(h, { props: { type: 'button' }, onPress: MemoryMessage.Cancelled() })
          .attr('data-action', 'cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    ),
)

export const MemoryNoDeps = MemoryDef.make({
  init: $ => {
    // A link may carry the search whose hits it shows: the answers load with the notes.
    const query = PageUrl.read().memoryQ
    return $.set({
      notes: [],
      hits: null,
      query,
      asked: query.trim(),
      answered: '',
      text: '',
      scope: 'project',
      kind: 'project',
      pending: null,
      notice: '',
      error: '',
      busy: query !== '',
    }).run(LoadNotes.make(), ...(query.trim() === '' ? [] : [Search.make({ query: query.trim() })]))
  },
  update: {
    Loaded: ($, { notes }) => $.evolve({ notes, hits: null, busy: false, error: '' }),
    Searched: ($, { query, hits }) =>
      query !== $.model.asked ? $.evolve({ busy: false }) : $.evolve({ hits, answered: query, asked: '', busy: false, error: '' }),
    SearchFailed: ($, { query, message }) => (query !== $.model.asked ? $.evolve({ busy: false }) : $.evolve({ asked: '', busy: false, error: message })),
    Saved: $ => $.evolve({ text: '', hits: null, busy: false, notice: 'Saved the note.', error: '' }).run(LoadNotes.make()),
    Forgotten: ($, { forgotten }) =>
      $.evolve({ busy: false, pending: null, notice: forgotten ? 'Forgot the note.' : 'The note was not there anymore.', error: '' }).run(LoadNotes.make()),
    TypedQuery: ($, { value }) => {
      PageUrl.write({ memoryQ: value.trim() === '' ? null : value })
      return $.evolve({ query: value, hits: null, asked: '', answered: '' })
    },
    SearchedByUrl: ($, { value }) => {
      const next = $.evolve({ query: value, asked: value.trim(), busy: value.trim() !== '' })
      return value.trim() === '' ? next.evolve({ hits: null, asked: '', answered: '', busy: false }) : next.run(Search.make({ query: value.trim() }))
    },
    TypedText: ($, { value }) => $.evolve({ text: value }),
    ChoseScope: ($, { scope }) => $.evolve({ scope }),
    ChoseKind: ($, { kind }) => $.evolve({ kind }),
    ClickedSearch: $ => $.evolve({ busy: true, asked: $.model.query.trim(), notice: '', error: '' }).run(Search.make({ query: $.model.query.trim() })),
    ClickedShowNewest: $ => $.evolve({ busy: true, hits: null, asked: '', answered: '', error: '' }).run(LoadNotes.make()),
    ClickedAdd: $ => $.evolve({ busy: true, notice: '', error: '' }).run(AddNote.make({ scope: $.model.scope, kind: $.model.kind, text: $.model.text.trim() })),
    ClickedForget: ($, { id }) => $.evolve({ pending: id, notice: '' }),
    Cancelled: $ => $.evolve({ pending: null }),
    Confirmed: $ => {
      const pending = $.model.pending
      if (pending === null) return $.evolve({})
      return $.evolve({ pending: null, busy: true, error: '' }).run(Forget.make({ id: pending }))
    },
    Failed: ($, { message }) => $.evolve({ busy: false, pending: null, error: message }),
  },
  subscriptions: () => [
    // The search is what a link carries, so Back and Forward are that search again.
    Subscription.make('memoryUrl', PageUrl.changes.pipe(Stream.map(() => MemoryMessage.SearchedByUrl({ value: PageUrl.read().memoryQ })))),
  ],
  view: (h, model) => {
    const searching = model.hits !== null
    /** A scope or kind picked by its own button: one pressed of the set, no native select to keep in sync. */
    const choices = <Value extends string>(options: {
      readonly label: string
      readonly values: ReadonlyArray<Value>
      readonly chosen: Value
      readonly pick: (value: Value) => MemoryMessageValue
    }) =>
      h.div
        .attr('role', 'group')
        .attr('aria-label', options.label)
        .class(styles.choices)
        .children(
          h.span.class(styles.choiceLabel).children(options.label),
          ...options.values.map(value =>
            Button(h, { props: { type: 'button' }, onPress: options.pick(value) })
              .attr('aria-pressed', String(value === options.chosen))
              .attr('data-choice', value)
              .class(value === options.chosen ? buttonClasses.primarySm : buttonClasses.secondarySm)
              .children(value),
          ),
        )
    return h.section
      .attr('id', 'memory-panel')
      .attr('aria-busy', String(model.busy))
      .class(classes(settingsPanel, phoneTargets))
      .children(
        model.error === '' ? h.p.attr('id', 'memory-error') : h.p.attrs({ id: 'memory-error', role: 'alert' }).class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'memory-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        h.div
          .attr('data-memory-search', '')
          .class(styles.search)
          .children(
            h.input
              .attr('id', 'memory-search')
              .attr('type', 'search')
              .attr('aria-label', 'Search notes')
              .attr('placeholder', 'Search notes')
              .class(styles.searchField)
              .value(model.query)
              .on('input', ({ value }) => MemoryMessage.TypedQuery({ value })),
            Button(h, { props: { type: 'button', disabled: model.busy || model.query.trim() === '' }, onPress: MemoryMessage.ClickedSearch() })
              .attr('data-action', 'search')
              .class(buttonClasses.secondarySm)
              .children('Search'),
            searching
              ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: MemoryMessage.ClickedShowNewest() })
                  .attr('data-action', 'newest')
                  .class(buttonClasses.secondarySm)
                  .children('Show newest')
              : [],
          ),
        model.asked === ''
          ? []
          : h.p.attr('data-memory-searching', model.asked).attr('role', 'status').class(settingsNote).children(`Searching notes for ${model.asked}…`),
        searching
          ? model.hits !== null && model.hits.length === 0
            ? h.p.attr('data-memory-empty', '').class(settingsNote).children(`No note matches ${model.answered}.`)
            : h.ul
                .attr('data-search-list', '')
                .class(styles.list)
                .children(...(model.hits ?? []).map(hit => noteRowView(h, model, hit.note, hit.score)))
          : model.notes.length === 0
            ? model.error === ''
              ? h.p.attr('data-memory-empty', '').class(settingsNote).children('No note stored yet.')
              : []
            : h.ul
                .attr('data-note-list', '')
                .class(styles.list)
                .children(...model.notes.map(note => noteRowView(h, model, note, null))),
        h.div
          .attr('data-memory-form', '')
          .class(styles.form)
          .children(
            h.label
              .class(styles.field)
              .attr('for', 'memory-text')
              .children(
                'Note',
                h.textarea
                  .attr('id', 'memory-text')
                  .attr('aria-label', 'Note')
                  .attr('rows', '3')
                  .attr('placeholder', 'A correction, a decision, who the user is…')
                  .class(styles.noteField)
                  .value(model.text)
                  .on('input', ({ value }) => MemoryMessage.TypedText({ value })),
              ),
            choices({ label: 'Kind', values: noteKinds, chosen: model.kind, pick: kind => MemoryMessage.ChoseKind({ kind }) }),
            choices({ label: 'Scope', values: noteScopes, chosen: model.scope, pick: scope => MemoryMessage.ChoseScope({ scope }) }),
            h.div.class(styles.actions).children(
              Button(h, { props: { type: 'button', disabled: model.busy || model.text.trim().length < minNoteLength }, onPress: MemoryMessage.ClickedAdd() })
                .attr('data-action', 'add')
                .class(buttonClasses.primarySm)
                .children('Add note'),
            ),
          ),
        model.pending === null ? [] : confirmView(h, model.pending),
      )
  },
})

/** What the section tells the shell: nothing, an island's one event is its panels' (`effect-ui/island.ts`). */
export const MemoryEvents = IslandEvents

/** Memory on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Memory = MemoryNoDeps.pipe(Component.provide([LoadNotes.layer, Search.layer, AddNote.layer, Forget.layer]))
