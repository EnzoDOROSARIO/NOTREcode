import { Command, Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { draftsCreate, draftsList } from '@maocode/drafts/contracts'
import { Effect, Queue, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import type { DraftSyncEvent } from './draft-sync.ts'

/**
 * The `draft` panel as an Effect UI component: one shared draft (plugins/drafts) open, edited and followed live; several
 * people, tabs or agents on the same draft converge through its CRDT. Without a draft it lists the drafts and starts a
 * new one, and tells the panel which draft to open (`draft-body.ts` keeps it with the layout). The text itself is never
 * in the Model: a Mount binds the fields to the draft's Yjs document (`draft-sync.ts`, its own chunk), so typing never
 * round-trips through an update.
 */

const DraftProps = Schema.Struct({ draftId: Schema.String, title: Schema.String })

/** A picker row: the fields it draws, so the list never holds a document. */
const DraftRow = Schema.Struct({ id: Schema.String, title: Schema.String, characters: Schema.Number })

const Status = Schema.Literals(['connecting', 'live', 'saving', 'removed'])
type Status = typeof Status.Type

export const DraftMessage = UiSchema.TaggedEnum({
  Listed: { drafts: Schema.Array(DraftRow) },
  Created: { draftId: Schema.String, title: Schema.String },
  Picked: { draftId: Schema.String, title: Schema.String },
  NewDraft: {},
  RetriedList: {},
  Synced: { title: Schema.String, characters: Schema.Number },
  Saving: { saving: Schema.Boolean },
  Removed: {},
  Failed: { message: Schema.String },
})
type DraftMessage = typeof DraftMessage.Type

/** What the panel learns: the draft to open, which the layout keeps with the panel's state. */
export const DraftEvents = UiSchema.TaggedEnum({ Chose: { draftId: Schema.String, title: Schema.String } })

const failed = (error: unknown) => Effect.succeed(DraftMessage.Failed({ message: describeError(error) }))

export class ListDrafts extends Command.Service<ListDrafts>()('draft-panel/ListDrafts', { args: {}, success: DraftMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(draftsList, { limit: 50 }).pipe(
          Effect.map(result =>
            DraftMessage.Listed({ drafts: result.drafts.map(draft => ({ id: draft.id, title: draft.title, characters: draft.characters })) }),
          ),
          Effect.catch(failed),
        )
    }),
  )
}

export class CreateDraft extends Command.Service<CreateDraft>()('draft-panel/CreateDraft', { args: {}, success: DraftMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(draftsCreate, { title: 'Untitled draft' }).pipe(
          Effect.map(created => DraftMessage.Created({ draftId: created.draft.id, title: created.draft.title })),
          Effect.catch(failed),
        )
    }),
  )
}

/**
 * The editor's binding, while its fields are on the page: Yjs, the sync code and the live carets load here, on the first
 * draft opened.
 */
export const DraftEditor = Mount.makeStream('DraftEditor', { args: { draftId: Schema.String } }, (element: Element, { draftId }) =>
  Stream.callback<DraftSyncEvent, never, KernelClient>(queue =>
    Effect.gen(function* () {
      const field = element.querySelector('textarea')
      if (field === null) return yield* Effect.never
      const client = yield* KernelClient
      const { bindDraft, newCursorSession } = yield* Effect.promise(() => import('./draft-sync.ts'))
      // The panel shows the same live carets as the composer, with names from `participants.resolve`.
      const { mountCursorOverlay } = yield* Effect.promise(() => import('./cursor-overlay.ts'))
      const overlay = yield* Effect.acquireRelease(
        Effect.sync(() => mountCursorOverlay({ field, invokeById: client.invokeById })),
        overlay => Effect.sync(() => overlay.destroy()),
      )
      return yield* bindDraft({
        client,
        draftId,
        field,
        titleField: element.querySelector('input[data-draft-title]'),
        emit: event => Queue.offerUnsafe(queue, event),
        cursors: { session: newCursorSession(), render: overlay.render },
      })
    }).pipe(Effect.andThen(Effect.never)),
  ),
)

const messageOf = (event: DraftSyncEvent): DraftMessage => {
  switch (event._tag) {
    case 'Synced':
      return DraftMessage.Synced({ title: event.title, characters: event.characters })
    case 'Saving':
      return DraftMessage.Saving({ saving: event.saving })
    case 'Failed':
      return DraftMessage.Failed({ message: event.message })
    case 'Removed':
      return DraftMessage.Removed()
  }
}

const statusWords = { connecting: 'Connecting', live: 'Live', saving: 'Saving', removed: 'Deleted' } satisfies Record<Status, string>

const dotBase = { flex: 'none', width: '7px', height: '7px', borderRadius: 'round' } as const

const dots = {
  connecting: css.class(dotBase, { backgroundColor: 'warning' }),
  live: css.class(dotBase, { backgroundColor: 'success' }),
  saving: css.class(dotBase, { backgroundColor: 'accent' }),
  removed: css.class(dotBase, { backgroundColor: 'danger' }),
}

const styles = {
  panel: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    boxSizing: 'border-box',
    height: '100%',
    minHeight: 0,
    padding: 2,
    phone: { padding: 1.5 },
  }),
  header: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  title: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    height: '36px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    fontWeight: 'semibold',
    _hover: { borderColor: 'border' },
    _focus: { borderColor: 'border-strong', backgroundColor: 'bg-raised' },
    phone: { height: '44px', fontSize: 'base' },
  }),
  status: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    color: 'fg-muted',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  text: css.class({
    flex: '1 1 auto',
    minHeight: '160px',
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'base',
    lineHeight: 'base',
    resize: 'none',
    _focus: { borderColor: 'border-strong' },
    '&[readonly]': { color: 'fg-muted' },
  }),
  editor: css.class({ display: 'flex', flexDirection: 'column', gap: 1, flex: '1 1 auto', minHeight: 0 }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none', overflowY: 'auto' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '36px',
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  meta: css.class({ flex: 'none', marginLeft: 'auto', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  newDraft: css.class({ flex: 'none', marginLeft: 'auto' }),
  heading: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  empty: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  emptyBox: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }),
}

const DraftDef = Html.component({
  name: 'DraftPanel',
  props: DraftProps,
  model: Schema.Struct({
    /** The draft shown; `''` lists the drafts to choose from. */
    draftId: Schema.String,
    title: Schema.String,
    characters: Schema.Number,
    status: Status,
    error: Schema.String,
    drafts: Schema.Array(DraftRow),
    list: Schema.Literals(['reading', 'known', 'failed']),
  }),
  message: DraftMessage,
  events: DraftEvents,
})

export const DraftNoDeps = DraftDef.make({
  init: $ => {
    const opened = $.set({
      draftId: $.props.draftId,
      title: $.props.title,
      characters: 0,
      status: 'connecting',
      error: '',
      drafts: [],
      list: $.props.draftId === '' ? 'reading' : 'known',
    })
    return $.props.draftId === '' ? opened.run(ListDrafts.make({})) : opened
  },
  update: {
    Listed: ($, { drafts }) => $.evolve({ drafts, list: 'known', error: '' }),
    Created: ($, { draftId, title }) => $.emit(DraftEvents.Chose({ draftId, title })),
    Picked: ($, { draftId, title }) => $.emit(DraftEvents.Chose({ draftId, title })),
    NewDraft: $ => $.evolve({ error: '' }).run(CreateDraft.make({})),
    RetriedList: $ => $.evolve({ list: 'reading', error: '' }).run(ListDrafts.make({})),
    Synced: ($, { title, characters }) => $.evolve({ title, characters, status: $.model.status === 'saving' ? 'saving' : 'live', error: '' }),
    Saving: ($, { saving }) => $.evolve({ status: $.model.status === 'removed' ? 'removed' : saving ? 'saving' : 'live' }),
    Removed: $ => $.evolve({ status: 'removed' }),
    Failed: ($, { message }) =>
      $.model.draftId === '' && $.model.list === 'reading' ? $.evolve({ list: 'failed', error: message }) : $.evolve({ error: message }),
  },
  view: (h, model) => {
    const error = model.error === '' ? false : h.p.class(inlineError).attr('role', 'alert').children(model.error)
    const newDraft = (extra: string) =>
      Button(h, { props: { type: 'button' }, onPress: DraftMessage.NewDraft() })
        .attr('id', 'draft-new')
        .class(classes(buttonClasses.primarySm, extra))
        .children('New draft')
    const pickerBody = () => {
      if (model.list === 'reading') return h.p.attr('id', 'drafts-reading').attr('role', 'status').class(styles.empty).children('Reading shared drafts…')
      if (model.list === 'failed')
        return h.div
          .attr('id', 'drafts-failed')
          .class(styles.emptyBox)
          .children(
            Button(h, { props: { type: 'button' }, onPress: DraftMessage.RetriedList() })
              .attr('id', 'drafts-retry')
              .class(buttonClasses.secondarySm)
              .children('Retry'),
          )
      if (model.drafts.length === 0)
        return h.div.attr('id', 'drafts-empty').class(styles.emptyBox).children(h.p.class(styles.empty).children('No shared drafts yet.'), newDraft(''))
      return h.ul.class(styles.list).children(
        ...model.drafts.map(draft =>
          h.li.key(draft.id).children(
            h.button
              .attr('type', 'button')
              .class(styles.row)
              .attr('data-draft-pick', draft.id)
              .on('click', () => DraftMessage.Picked({ draftId: draft.id, title: draft.title }))
              .children(h.span.class(truncate).children(draft.title), h.span.class(styles.meta).children(`${draft.characters} chars`)),
          ),
        ),
      )
    }
    if (model.draftId === '')
      return h.div
        .class(classes(styles.panel, phoneTargets))
        .attr('data-draft-picker', '')
        .children(
          h.div.class(styles.header).children(
            h.h2.class(styles.heading).children('Shared drafts'),
            // No draft yet: the empty state below carries the one action, so it is not drawn twice.
            model.drafts.length === 0 ? false : newDraft(styles.newDraft),
          ),
          pickerBody(),
          error,
        )
    // The title and the text are uncontrolled fields the Mount keeps in step with the draft.
    return h.div
      .key(model.draftId)
      .class(classes(styles.panel, phoneTargets))
      .attr('data-draft', model.draftId)
      .onMount(DraftEditor({ draftId: model.draftId }).pipe(Mount.map(messageOf)))
      .children(
        h.div
          .class(styles.header)
          .children(
            h.input.attr('type', 'text').class(styles.title).attr('data-draft-title', '').attr('aria-label', 'Draft title').attr('placeholder', model.title),
            h.span
              .class(styles.status)
              .attr('data-draft-status', model.status)
              .attr('aria-live', 'polite')
              .children(h.span.class(dots[model.status]), `${statusWords[model.status]} · ${model.characters}`),
          ),
        h.div.class(styles.editor).children(
          h.textarea
            .class(styles.text)
            .attr('data-draft-text', '')
            .attr('aria-label', model.title === '' ? 'Draft text' : `${model.title} text`)
            .attr('readonly', model.status === 'connecting' || model.status === 'removed' ? '' : undefined)
            .attr('spellcheck', 'true'),
        ),
        error,
      )
  },
})

/** The panel on Effect UI: its Commands read through the page's connection, provided by the island at mount. */
export const Draft = DraftNoDeps.pipe(Component.provide([ListDrafts.layer, CreateDraft.layer]))
