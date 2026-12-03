import { Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'
import { classes, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { Attachments, type Pending } from './attachments.ts'
import { ComposerFacts, composerChannels } from './composer-facts.ts'
import { adoptDrawn } from './echoes.ts'

/**
 * A thread tab's composer field as an Effect UI component (`plans/30-effect-ui.md`, phase 3): the attachment tray, the
 * growing draft and its keys, and the hosts the `@` completion and the shared draft's carets mount into. It is the top
 * of the composer card; the card's control row (attach, plan, model, context, Send) is the thread panel's own region
 * (`thread-regions.ts`). The thread view keeps the draft, the files and the run (`composer-facts.ts`): every edit is
 * reported up as it happens, and every draw of the thread view comes back down through the panel's channel.
 *
 * A keystroke races its own echo: the field holds "ab" while the thread view still draws "a". The drafts this component
 * reported and has not seen drawn back are its `echoes`, and a fact that is one of them is late, not new; any other
 * draft (a command typed it, a send cleared it, another person's edit arrived) replaces the field's.
 */

const ComposerProps = Schema.Struct({
  /** The layout's panel id: the channel the thread view publishes this tab's facts on. */
  panel: Schema.String,
})

export const ComposerMessage = UiSchema.TaggedEnum({
  Received: { facts: ComposerFacts },
  Typed: { value: Schema.String },
  SlashAsked: {},
  Submitted: {},
  SubmittedNow: {},
  SubmittedQueue: {},
  RemovedFile: { index: Schema.Number },
})
export type ComposerMessage = typeof ComposerMessage.Type

/** What the composer asks the thread view to do: the same messages its Foldkit form sent. */
export const ComposerEvents = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  SlashAsked: {},
  Submitted: {},
  SubmittedNow: {},
  SubmittedQueue: {},
  RemovedFile: { index: Schema.Number },
})

/**
 * The `@` completion binds the field, its list and its keys (`mention-composer.ts`, loaded with this mount). It reports
 * no message: a pick reaches this composer as an `input` event on the field, the same one typing produces.
 */
export const Mentions = Mount.makeStream('ComposerMentions', { args: {} }, (element: Element) =>
  Stream.unwrap(Effect.promise(() => import('./mention-composer.ts')).pipe(Effect.map(widget => widget.compose({ element })))),
)

/** The shared draft: presence on mount, the CRDT binder only once a second person watches (`composer-presence.ts`). */
export const SharedDraft = Mount.makeStream('ComposerSharedDraft', { args: { threadId: Schema.String } }, (element: Element, { threadId }) =>
  Stream.unwrap(
    Effect.promise(() => import('./composer-presence.ts')).pipe(Effect.map(gate => gate.compose({ element, threadId, updated: ({ value }) => value }))),
  ),
)

const styles = {
  field: css.class({ display: 'flex', minWidth: 0 }),
  input: css.class({
    flex: 1,
    boxSizing: 'border-box',
    minHeight: '44px',
    // DSH's editor grows to about 14 lines, then scrolls.
    maxHeight: '40dvh',
    paddingTop: 1.5,
    paddingBottom: 0.5,
    paddingInline: 2,
    border: 0,
    outline: 'none',
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    lineHeight: 'tight',
    resize: 'none',
    fieldSizing: 'content',
    _placeholder: { color: 'fg-subtle' },
    phone: { paddingInline: 1.5 },
  }),
  tray: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, paddingInline: 1.5, paddingTop: 1.5 }),
  chip: css.class({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    maxWidth: '220px',
    minHeight: '44px',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
    fontSize: 'xs',
    color: 'fg-muted',
  }),
  chipName: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg' }),
  chipMeta: css.class({ flex: 'none', whiteSpace: 'nowrap' }),
  thumb: css.class({ flex: 'none', width: '36px', height: '36px', borderRadius: 'md', objectFit: 'cover', backgroundColor: 'bg' }),
  remove: css.class({
    flex: 'none',
    minWidth: '28px',
    minHeight: '28px',
    border: 0,
    borderRadius: 'full',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minWidth: '44px', minHeight: '44px' },
  }),
}

const ComposerModel = Schema.Struct({
  facts: ComposerFacts,
  /** What the field shows: the person's own typing, ahead of the thread view's draw by the echoes still in flight. */
  draft: Schema.String,
  /** Drafts reported up and not drawn back yet, oldest first. */
  echoes: Schema.Array(Schema.String),
})
type ComposerModel = typeof ComposerModel.Type

const ComposerDef = Html.component({
  name: 'Composer',
  props: ComposerProps,
  model: ComposerModel,
  message: ComposerMessage,
  events: ComposerEvents,
})

/** The field after the thread view drew `facts`: its own draft while the draw is one of its echoes, the drawn one otherwise. */
export const receive = (model: ComposerModel, facts: ComposerFacts): ComposerModel => {
  const field = adoptDrawn({ drawn: facts.draft, field: model.draft, echoes: model.echoes })
  return { facts, draft: field.field, echoes: field.echoes }
}

export const Composer = ComposerDef.make({
  init: $ => {
    const facts = composerChannels.of($.props.panel).current()
    return $.set({ facts, draft: facts.draft, echoes: [] })
  },
  subscriptions: $ => [Subscription.make('facts', composerChannels.of($.props.panel).changes.pipe(Stream.map(facts => ComposerMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => $.set(receive($.model, facts)),
    Typed: ($, { value }) => $.evolve({ draft: value, echoes: [...$.model.echoes, value] }).emit(ComposerEvents.Typed({ value })),
    SlashAsked: $ => $.emit(ComposerEvents.SlashAsked()),
    Submitted: $ => $.emit(ComposerEvents.Submitted()),
    SubmittedNow: $ => $.emit(ComposerEvents.SubmittedNow()),
    SubmittedQueue: $ => $.emit(ComposerEvents.SubmittedQueue()),
    RemovedFile: ($, { index }) => $.emit(ComposerEvents.RemovedFile({ index })),
  },
  view: (h, model) => {
    const facts = model.facts
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    const tray = (pending: ReadonlyArray<Pending>) =>
      pending.length === 0
        ? h.div.attr('id', id('attachment-tray')).attr('hidden', '')
        : h.ul
            .attr('id', id('attachment-tray'))
            .class(styles.tray)
            .attr('aria-label', 'Attachments')
            .children(
              ...pending.map((file, index) =>
                h.li
                  .key(`${index}:${file.name}`)
                  .class(styles.chip)
                  .attr('data-part', 'pending-file')
                  .children(
                    ...(Attachments.isImage(file.mediaType) ? [h.img.class(styles.thumb).attr('src', file.dataUrl).attr('alt', '')] : []),
                    h.span.class(styles.chipName).attr('title', file.name).children(file.name),
                    h.span.class(styles.chipMeta).children(Attachments.sizeLabel(file.size)),
                    h.button
                      .attr('type', 'button')
                      .class(classes(styles.remove, phoneTargets))
                      .attr('aria-label', `Remove ${file.name}`)
                      .on('click', ComposerMessage.RemovedFile({ index }))
                      .children('×'),
                  ),
              ),
            )

    return h.div.children(
      tray(facts.pending),
      h.div
        .attr('data-part', 'mentions')
        .attr('data-thread', facts.threadId)
        .attr('data-menu-id', id('mentions'))
        .onMount(Mentions({}).pipe(Mount.map(() => Component.noop))),
      h.form
        .attr('id', id('composer'))
        .attr('data-part', 'composer')
        .class(styles.field)
        .on('submit', ComposerMessage.Submitted())
        .children(
          h.textarea
            .attr('id', id('message-draft'))
            .class(styles.input)
            .attr('aria-label', 'Message')
            .attr('placeholder', facts.threadId === '' ? 'Ask anything' : facts.busy ? 'Steer the running turn' : 'Reply')
            .attr('rows', '1')
            .value(model.draft)
            .on('input', ({ value }) => ComposerMessage.Typed({ value }))
            .on(
              'keydown',
              ({ key, shift, alt, meta, ctrl, composing }) => {
                if (composing) return undefined
                const plain = !shift && !alt && !meta && !ctrl
                // `/` on an empty composer opens the command list (a command typed mid-sentence keeps typing).
                if (key === '/' && model.draft === '' && plain) return ComposerMessage.SlashAsked()
                // Alt+Enter while a turn runs queues the draft for after it (DSH's queue), instead of steering it.
                if (key === 'Enter' && alt && !shift && facts.busy) return ComposerMessage.SubmittedQueue()
                if (key !== 'Enter' || shift || alt) return undefined
                return facts.busy && (meta || ctrl) ? ComposerMessage.SubmittedNow() : ComposerMessage.Submitted()
              },
              { preventDefault: true },
            ),
          // Keyed by thread: the mount starts when a thread opens and restarts when another one shows, and its element is
          // the caret overlay's container (the shared-draft binder draws the other people's carets there).
          ...(facts.threadId === ''
            ? []
            : [
                h.div
                  .key(facts.threadId)
                  .attr('data-part', 'composer-cursors')
                  .attr('aria-hidden', 'true')
                  .onMount(SharedDraft({ threadId: facts.threadId }).pipe(Mount.map(value => ComposerMessage.Typed({ value })))),
              ]),
        ),
    )
  },
})
