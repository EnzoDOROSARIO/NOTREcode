import { Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, srOnly } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '../icons.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { Attachments, maxPending, type Pending, PickedFile } from './attachments.ts'
import { ComposerFacts, composerChannels } from './composer-facts.ts'
import { adoptDrawn } from './echoes.ts'

/**
 * A thread tab's composer as an Effect UI component (`plans/30-effect-ui.md`, phase 3): the field, its keys, the attach,
 * stop and send controls, the attachment tray, and the hosts the `@` completion, the shared draft's carets and the
 * starter tasks mount into. The thread view keeps the draft, the files and the run (`composer-facts.ts`): every edit is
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
  PickFiles: {},
  Dropped: { files: Schema.Array(PickedFile) },
  RemovedFile: { index: Schema.Number },
  Interrupt: {},
  ReceivedStarters: { tasks: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, prompt: Schema.String })) },
  SelectedStarter: { id: Schema.String },
})
export type ComposerMessage = typeof ComposerMessage.Type

/** What the composer asks the thread view to do: the same messages its Foldkit form sent. */
export const ComposerEvents = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  SlashAsked: {},
  Submitted: {},
  SubmittedNow: {},
  PickFiles: {},
  GotFiles: { files: Schema.Array(PickedFile) },
  RemovedFile: { index: Schema.Number },
  Interrupt: {},
  ReceivedStarters: { tasks: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, prompt: Schema.String })) },
  SelectedStarter: { id: Schema.String },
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

type StarterOut =
  | { readonly _tag: 'Received'; readonly tasks: ReadonlyArray<{ readonly id: string; readonly title: string; readonly prompt: string }> }
  | { readonly _tag: 'Selected'; readonly id: string }

/** The empty thread's starter tasks (`starter-tasks.ts`, loaded with this mount): the rows live in the host. */
export const Starters = Mount.makeStream('ComposerStarters', { args: {} }, (element: Element) =>
  Stream.unwrap(
    Effect.promise(() => import('./starter-tasks.ts')).pipe(
      Effect.map(starter =>
        starter.tasks<StarterOut>({
          element,
          received: ({ tasks }) => ({ _tag: 'Received', tasks }),
          selected: ({ id }) => ({ _tag: 'Selected', id }),
        }),
      ),
    ),
  ),
)

const styles = {
  composer: css.class({
    display: 'flex',
    alignItems: 'flex-end',
    gap: 1,
    paddingBlock: 1,
    paddingRight: 1,
    paddingLeft: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'xl',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    // The draft has no ring of its own: the composer box carries the one focus ring (DESIGN.md, focus = accent).
    _focusWithin: { borderColor: 'fg-subtle', outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    // A phone keeps the text full width and puts the buttons on a row under it, so a running turn's four
    // controls never squeeze the draft or push the page sideways.
    phone: { flexWrap: 'wrap', paddingLeft: 1 },
  }),
  input: css.class({
    flex: 1,
    boxSizing: 'border-box',
    minHeight: '36px',
    maxHeight: '40dvh',
    phone: { order: -1, flexBasis: '100%', minHeight: '44px', paddingBlock: 1.25, paddingInline: 1 },
    paddingBlock: 0.75,
    paddingInline: 0,
    border: 0,
    outline: 'none',
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    lineHeight: 'tight',
    resize: 'none',
    fieldSizing: 'content',
    _placeholder: { color: 'fg-subtle' },
  }),
  bar: css.class({ display: 'flex', flex: 'none', alignItems: 'center', gap: 0.5, phone: { marginLeft: 'auto' } }),
  /** The one right seat: the control the draft asks for right now, always in the same place. */
  seat: css.class({ display: 'flex', flex: 'none', alignItems: 'center' }),
  round: css.class({ borderRadius: 'full', borderColor: 'border-strong', '&:disabled': { opacity: 0.5, cursor: 'default' } }),
  send: css.class({
    borderRadius: 'full',
    borderColor: 'transparent',
    backgroundColor: 'fg',
    color: 'bg',
    _hover: { backgroundColor: 'fg' },
    '&:disabled': { backgroundColor: 'bg-muted', color: 'fg-subtle', cursor: 'default' },
  }),
  tray: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, paddingInline: 2, paddingTop: 1 }),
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
    PickFiles: $ => $.emit(ComposerEvents.PickFiles()),
    Dropped: ($, { files }) => $.emit(ComposerEvents.GotFiles({ files })),
    RemovedFile: ($, { index }) => $.emit(ComposerEvents.RemovedFile({ index })),
    Interrupt: $ => $.emit(ComposerEvents.Interrupt()),
    ReceivedStarters: ($, { tasks }) => $.emit(ComposerEvents.ReceivedStarters({ tasks })),
    SelectedStarter: ($, { id }) => $.emit(ComposerEvents.SelectedStarter({ id })),
  },
  view: (h, model) => {
    const facts = model.facts
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    const empty = model.draft.trim() === ''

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

    const iconButton = (options: {
      readonly id: string
      readonly label: string
      readonly icon: string
      readonly tone: string
      readonly disabled: boolean
      readonly type: 'button' | 'submit'
      readonly onPress?: ComposerMessage
    }) => {
      const button = h.button
        .attr('id', id(options.id))
        .attr('type', options.type)
        .attr('aria-label', options.label)
        .attr('title', options.label)
        .class(classes(buttonClasses.iconSquare, options.tone))
        .disabled(options.disabled)
      // The words stay in the button, hidden, as the Foldkit icon buttons kept them: its name and its text agree.
      return (options.onPress === undefined ? button : button.on('click', options.onPress)).children(
        h.span.class(options.icon).attr('aria-hidden', 'true'),
        h.span.class(srOnly).children(options.label),
      )
    }

    /**
     * One right seat, whatever the run is doing: Send while the draft is idle, Stop on a busy empty draft, and Steer once
     * a busy draft holds text. The position of the seat never moves, so the hand that pressed Send finds Stop in the same
     * place, and no disabled control sits beside it waiting to become useful.
     */
    const seat = iconButton(
      facts.busy
        ? empty
          ? {
              id: 'interrupt',
              label: 'Stop',
              icon: iconMasks.stop,
              tone: styles.round,
              disabled: facts.runId === '',
              type: 'button',
              onPress: ComposerMessage.Interrupt(),
            }
          : {
              id: 'send',
              label: 'Steer at the next step (Enter)',
              icon: iconMasks.steer,
              tone: styles.send,
              disabled: facts.runId === '',
              type: 'submit',
            }
        : { id: 'send', label: 'Send', icon: iconMasks.send, tone: styles.send, disabled: empty && facts.pending.length === 0, type: 'submit' },
    )

    /** A busy draft that holds text can also stop the run, or leave the draft for now: both stay beside the seat. */
    const asides =
      facts.busy && !empty
        ? [
            iconButton({
              id: 'interrupt',
              label: 'Stop',
              icon: iconMasks.stop,
              tone: styles.round,
              disabled: facts.runId === '',
              type: 'button',
              onPress: ComposerMessage.Interrupt(),
            }),
            iconButton({
              id: 'steer-now',
              label: 'Interrupt and send now (⌘/Ctrl+Enter)',
              icon: iconMasks.now,
              tone: styles.round,
              disabled: facts.runId === '',
              type: 'button',
              onPress: ComposerMessage.SubmittedNow(),
            }),
          ]
        : []

    return h.div.children(
      ...(facts.error === '' ? [] : [h.p.attr('id', id('thread-error')).class(inlineError).attr('role', 'alert').children(facts.error)]),
      // The starter tasks wait while the first-run card is the empty page's prompt (VISION §2.13).
      ...(facts.starters
        ? [
            h.div.onMount(
              Starters({}).pipe(
                Mount.map(out =>
                  out._tag === 'Received' ? ComposerMessage.ReceivedStarters({ tasks: out.tasks }) : ComposerMessage.SelectedStarter({ id: out.id }),
                ),
              ),
            ),
          ]
        : []),
      tray(facts.pending),
      h.div
        .attr('data-part', 'mentions')
        .attr('data-thread', facts.threadId)
        .attr('data-menu-id', id('mentions'))
        .onMount(Mentions({}).pipe(Mount.map(() => Component.noop))),
      h.form
        .attr('id', id('composer'))
        .attr('data-part', 'composer')
        .class(styles.composer)
        .on('submit', ComposerMessage.Submitted())
        .dropTarget({ accepts: ['Files'] })
        .on('drop', ({ files }) => ComposerMessage.Dropped({ files }))
        .children(
          iconButton({
            id: 'attach',
            label: 'Attach files',
            icon: iconMasks.attach,
            tone: classes(styles.round, phoneTargets),
            disabled: facts.busy || facts.pending.length >= maxPending,
            type: 'button',
            onPress: ComposerMessage.PickFiles(),
          }),
          h.textarea
            .attr('id', id('message-draft'))
            .class(styles.input)
            .attr('aria-label', 'Message')
            .attr('placeholder', facts.threadId === '' ? 'Start a new thread' : 'Reply')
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
          h.div
            .class(classes(styles.bar, phoneTargets))
            .attr('data-part', 'composer-bar')
            .children(...asides, h.div.attr('data-part', 'composer-seat').class(styles.seat).children(seat)),
        ),
    )
  },
})
