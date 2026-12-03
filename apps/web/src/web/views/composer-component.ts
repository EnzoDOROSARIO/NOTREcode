import { Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '../icons.ts'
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
  Submitted: {},
  SubmittedNow: {},
  SubmittedQueue: {},
  RemovedFile: { index: Schema.Number },
  OpenedPending: { index: Schema.Number },
})
export type ComposerMessage = typeof ComposerMessage.Type

/** What the composer asks the thread view to do: the same messages its Foldkit form sent. */
export const ComposerEvents = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  Submitted: {},
  SubmittedNow: {},
  SubmittedQueue: {},
  RemovedFile: { index: Schema.Number },
  /** A pending image's tile: the gallery opens on it (`pending:<index>`). */
  OpenedPending: { index: Schema.Number },
})

/**
 * DSH's strip of attachments scrolls sideways: its ‹ and › move it by most of its width, and each shows only while
 * there is more that way. The strip's own scroll state, so the Model never holds a pixel offset.
 */
export const TrayScroll = Mount.makeStream('ComposerTrayScroll', { args: {} }, (element: Element) =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const strip = element.querySelector('[data-part="tray-strip"]')
        const back = element.querySelector('[data-part="tray-back"]')
        const next = element.querySelector('[data-part="tray-next"]')
        if (!(strip instanceof HTMLElement) || !(back instanceof HTMLElement) || !(next instanceof HTMLElement)) return () => undefined
        const mark = () => {
          back.hidden = strip.scrollLeft <= 1
          next.hidden = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1
        }
        const step = (direction: number) => () => strip.scrollBy({ left: direction * strip.clientWidth * 0.8, behavior: 'smooth' })
        const toBack = step(-1)
        const toNext = step(1)
        const observer = new ResizeObserver(mark)
        observer.observe(strip)
        strip.addEventListener('scroll', mark, { passive: true })
        back.addEventListener('click', toBack)
        next.addEventListener('click', toNext)
        mark()
        return () => {
          observer.disconnect()
          strip.removeEventListener('scroll', mark)
          back.removeEventListener('click', toBack)
          next.removeEventListener('click', toNext)
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)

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
  // DSH's strip: square tiles in one row that scrolls sideways, with ‹ › over its edges.
  tray: css.class({ position: 'relative', paddingInline: 1.5, paddingTop: 1.5 }),
  strip: css.class({
    display: 'flex',
    gap: 1,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    overflowX: 'auto',
    scrollSnapType: 'x proximity',
    scrollbarWidth: 'none',
    '&::-webkit-scrollbar': { display: 'none' },
  }),
  tile: css.class({
    position: 'relative',
    flex: 'none',
    width: '64px',
    height: '64px',
    scrollSnapAlign: 'start',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
    _hover: { '& > [data-part="tray-remove"]': { opacity: 1 } },
    phone: { width: '72px', height: '72px' },
  }),
  open: css.class({ display: 'block', width: '100%', height: '100%', padding: 0, border: 0, backgroundColor: 'transparent', cursor: 'zoom-in' }),
  image: css.class({ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }),
  fileTile: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 0.25,
    width: '100%',
    height: '100%',
    paddingInline: 0.5,
    color: 'fg-muted',
    fontSize: '2xs',
  }),
  fileName: css.class({ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg' }),
  remove: css.class({
    position: 'absolute',
    top: '3px',
    right: '3px',
    display: 'grid',
    placeItems: 'center',
    width: '20px',
    height: '20px',
    padding: 0,
    border: 0,
    borderRadius: 'full',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    opacity: 0,
    transitionProperty: 'opacity',
    transitionDuration: 'fast',
    '&:focus-visible': { opacity: 1 },
    touch: { opacity: 1, width: '28px', height: '28px' },
    phone: { opacity: 1 },
  }),
  arrow: css.class({
    position: 'absolute',
    top: 'calc(50% + 6px)',
    transform: 'translateY(-50%)',
    display: 'grid',
    placeItems: 'center',
    width: '32px',
    height: '32px',
    padding: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'full',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'control',
    cursor: 'pointer',
    '&[hidden]': { display: 'none' },
  }),
  arrowBack: css.class({ left: '4px' }),
  arrowNext: css.class({ right: '4px' }),
  flip: css.class({ transform: 'rotate(180deg)' }),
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
    Submitted: $ => $.emit(ComposerEvents.Submitted()),
    SubmittedNow: $ => $.emit(ComposerEvents.SubmittedNow()),
    SubmittedQueue: $ => $.emit(ComposerEvents.SubmittedQueue()),
    RemovedFile: ($, { index }) => $.emit(ComposerEvents.RemovedFile({ index })),
    OpenedPending: ($, { index }) => $.emit(ComposerEvents.OpenedPending({ index })),
  },
  view: (h, model) => {
    const facts = model.facts
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    const tile = (file: Pending, index: number) =>
      h.li
        .key(`${index}:${file.name}`)
        .class(styles.tile)
        .attr('data-part', 'pending-file')
        .attr('title', `${file.name} · ${Attachments.sizeLabel(file.size)}`)
        .children(
          Attachments.isImage(file.mediaType)
            ? h.button
                .attr('type', 'button')
                .class(styles.open)
                .attr('aria-label', `Open ${file.name}`)
                .on('click', ComposerMessage.OpenedPending({ index }))
                .children(h.img.class(styles.image).attr('src', file.dataUrl).attr('alt', ''))
            : h.span
                .class(styles.fileTile)
                .children(
                  h.span.class(iconMasks.attach).attr('aria-hidden', 'true'),
                  h.span.class(styles.fileName).attr('data-part', 'file-name').children(file.name),
                  h.span.children(Attachments.sizeLabel(file.size)),
                ),
          h.button
            .attr('type', 'button')
            .class(styles.remove)
            .attr('data-part', 'tray-remove')
            .attr('aria-label', `Remove ${file.name}`)
            .on('click', ComposerMessage.RemovedFile({ index }))
            .children('×'),
        )
    const tray = (pending: ReadonlyArray<Pending>) =>
      pending.length === 0
        ? h.div.attr('id', id('attachment-tray')).attr('hidden', '')
        : h.div
            .attr('id', id('attachment-tray'))
            .class(styles.tray)
            .onMount(TrayScroll({}).pipe(Mount.map(() => Component.noop)))
            .children(
              h.ul
                .class(styles.strip)
                .attr('data-part', 'tray-strip')
                .attr('aria-label', 'Attachments')
                .children(...pending.map(tile)),
              h.button
                .attr('type', 'button')
                .class(classes(styles.arrow, styles.arrowBack))
                .attr('data-part', 'tray-back')
                .attr('aria-label', 'Earlier attachments')
                .attr('hidden', '')
                .children(h.span.class(classes(iconMasks.chevron, styles.flip)).attr('aria-hidden', 'true')),
              h.button
                .attr('type', 'button')
                .class(classes(styles.arrow, styles.arrowNext))
                .attr('data-part', 'tray-next')
                .attr('aria-label', 'Later attachments')
                .attr('hidden', '')
                .children(h.span.class(iconMasks.chevron).attr('aria-hidden', 'true')),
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
            // DSH's field says what it takes: the two keys that open its menus ride along after the words.
            .attr(
              'placeholder',
              facts.busy
                ? facts.busyEnter === 'queue'
                  ? 'Queue a message for after this turn'
                  : 'Steer the turn at its next step'
                : `${facts.threadId === '' ? 'Ask anything' : 'Reply'}   @ mention · / commands`,
            )
            .attr('rows', '1')
            .value(model.draft)
            .on('input', ({ value }) => ComposerMessage.Typed({ value }))
            .on(
              'keydown',
              ({ key, shift, alt, meta, ctrl, composing }) => {
                if (composing) return undefined
                // While a turn runs (DSH): Enter does what `web.busyEnter` says (queue by default, or steer at the next
                // step), Alt+Enter the other, Mod+Enter interrupts the turn and sends now.
                const queue = ComposerMessage.SubmittedQueue()
                const steer = ComposerMessage.Submitted()
                if (key === 'Enter' && alt && !shift && facts.busy) return facts.busyEnter === 'queue' ? steer : queue
                if (key !== 'Enter' || shift || alt) return undefined
                if (facts.busy && (meta || ctrl)) return ComposerMessage.SubmittedNow()
                if (!facts.busy) return ComposerMessage.Submitted()
                return facts.busyEnter === 'queue' ? queue : steer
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
