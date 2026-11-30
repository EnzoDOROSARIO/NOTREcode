import { Subscription, UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema, Stream } from 'effect'
import { classes, phoneTargets, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { slotItems } from '../effect-ui/slot-items.ts'
import { Format } from '../format.ts'
import { iconMasks } from '../icons.ts'
import { prose } from '../markdown-blocks.ts'
import type { FileRef, Item, SteerStatus, ToolRow } from '../timeline.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { Attachments } from './attachments.ts'
import { markdownNodes } from './markdown-view.ts'
import { TimelineFacts, timelineChannels } from './timeline-facts.ts'

/**
 * A thread tab's timeline as an Effect UI component (`plans/30-effect-ui.md`, phase 3): user bubbles, answers drawn as
 * Markdown, one row per tool call that opens to its input and result, the steering notes, the "Show earlier messages"
 * row, "Share as draft", and the plugin slots under a tool row, beside its head and after a finished turn. The thread
 * view keeps the messages and the run and publishes the rows on the tab's own channel (`timeline-facts.ts`); this
 * draws them and reports what the person did.
 */

const TimelineProps = Schema.Struct({
  /** The layout's panel id: the channel the thread view publishes this tab's rows on. */
  panel: Schema.String,
})

export const TimelineMessage = UiSchema.TaggedEnum({
  Received: { facts: TimelineFacts },
  ToggledTool: { callId: Schema.String },
  ShowedEarlier: {},
  SharedAsDraft: { messageId: Schema.String, text: Schema.String },
})

/** What the timeline asks the thread view to do: the same messages its Foldkit rows sent. */
export const TimelineEvents = UiSchema.TaggedEnum({
  ToggledTool: { callId: Schema.String },
  ShowedEarlier: {},
  SharedAsDraft: { messageId: Schema.String, text: Schema.String },
})

const statusWords = {
  running: 'Running',
  approval: 'Waiting for approval',
  done: 'Done',
  failed: 'Failed',
  idle: 'Not run',
} satisfies Record<ToolRow['status'], string>

const toolDotBase = { flex: 'none', width: '7px', height: '7px', borderRadius: 'round' } as const

const toolDots = {
  idle: css.class(toolDotBase, { backgroundColor: 'fg-subtle' }),
  done: css.class(toolDotBase, { backgroundColor: 'success' }),
  failed: css.class(toolDotBase, { backgroundColor: 'danger' }),
  approval: css.class(toolDotBase, { backgroundColor: 'warning' }),
  running: css.class(toolDotBase, { backgroundColor: 'accent', animation: 'pulse 1.4s ease-in-out infinite' }),
} satisfies Record<ToolRow['status'], string>

const steerWords = {
  queued: { 'next-step': 'Queued for the next step', now: 'Interrupting' },
  delivered: { 'next-step': 'Delivered', now: 'Delivered' },
  applied: { 'next-step': 'Applied', now: 'Applied' },
} as const

/**
 * The states a person has to notice say so in words beside the dot: a row waiting on their approval, and a row that
 * failed. The other states keep the dot alone, with the word for screen readers.
 */
const labelled = { idle: false, done: false, running: false, approval: true, failed: true } satisfies Record<ToolRow['status'], boolean>

const styles = {
  timeline: css.class({ display: 'flex', flexDirection: 'column', gap: 2 }),
  author: css.class({ margin: 0, marginBottom: 0.25, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  turnUser: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', alignSelf: 'flex-end', maxWidth: 'min(85%, 600px)' }),
  bubble: css.class({
    paddingBlock: 1,
    paddingInline: 1.75,
    borderRadius: 'xl',
    backgroundColor: 'bg-muted',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  turnAgent: css.class({ minWidth: 0 }),
  /** The blinking caret after the last block of an answer that is still streaming. */
  liveCaret: css.class({
    '& > :last-child::after': {
      content: '""',
      display: 'inline-block',
      width: '7px',
      height: '1em',
      marginLeft: 0.25,
      verticalAlign: '-0.15em',
      borderRadius: 'px',
      backgroundColor: 'fg-muted',
      animation: 'pulse 1s steps(2, start) infinite',
    },
  }),
  notice: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'xs', textAlign: 'center' }),
  tool: css.class({ '& + &': { marginTop: '-1.5' } }),
  toolHeadRow: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  toolMeta: css.class({ flex: 'none', marginLeft: 'auto', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  turnFooter: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  share: css.class({
    alignSelf: 'flex-start',
    minHeight: '28px',
    marginTop: 0.5,
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    opacity: 0,
    transitionProperty: 'opacity, background-color, color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    _groupHover: { opacity: 1 },
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { opacity: 1 },
    '[data-turn="user"] > &': { alignSelf: 'flex-end' },
    touch: { opacity: 1, minHeight: '44px' },
    phone: { opacity: 1, minHeight: '44px' },
  }),
  toolHead: css.class({
    display: 'flex',
    // The trigger is the row's target, not its label's width: a short call still opens from anywhere the row has room,
    // and the plugin's meta sits beside it, outside the button (`flex: 1` leaves the button what the meta does not take).
    flex: '1',
    alignItems: 'center',
    gap: 1,
    minWidth: 0,
    maxWidth: '100%',
    minHeight: '32px',
    marginLeft: '-1',
    paddingBlock: 0.25,
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '& > [data-part="tool-chevron"]': {
      color: 'fg-subtle',
      flex: 'none',
      width: '14px',
      height: '14px',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
      transitionTimingFunction: 'hover',
    },
    '&[aria-expanded="true"] > [data-part="tool-chevron"]': { transform: 'rotate(90deg)' },
    phone: { minHeight: '44px' },
  }),
  /** The word a state that needs the person says, leading the row: the dot alone carries no meaning at a glance. */
  toolStatus: css.class({
    flex: 'none',
    fontWeight: 'medium',
    '&[data-status="failed"]': { color: 'danger-ink' },
    '&[data-status="approval"]': { color: 'warning-ink' },
  }),
  toolName: css.class({ flex: 'none', color: 'fg', fontWeight: 'medium' }),
  toolArgs: css.class({ minWidth: 0, fontFamily: 'mono', fontSize: 'xs' }),
  toolBody: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    marginTop: 0.5,
    marginRight: 0,
    marginBottom: 1,
    $raw: { marginLeft: '3px' },
    paddingLeft: 2,
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
  }),
  toolPre: css.class({
    maxHeight: '320px',
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.25,
    overflow: 'auto',
    borderRadius: 'md',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'tight',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  }),
  toolError: css.class({ color: 'danger-ink' }),
  steerStatus: css.class({ margin: 0, marginTop: 0.25, color: 'fg-subtle', fontSize: 'xs', '&[data-state="applied"]': { color: 'success-ink' } }),
  earlier: css.class({ display: 'flex', justifyContent: 'center' }),
  files: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'flex-end', gap: 1, marginBottom: 0.5 }),
  image: css.class({
    display: 'block',
    maxWidth: 'min(240px, 70vw)',
    maxHeight: '240px',
    borderRadius: 'lg',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    objectFit: 'contain',
    backgroundColor: 'bg-muted',
  }),
  placeholder: css.class({ width: '120px', height: '90px', borderRadius: 'lg', backgroundColor: 'bg-muted' }),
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
}

const TimelineDef = Html.component({
  name: 'Timeline',
  props: TimelineProps,
  model: TimelineFacts,
  message: TimelineMessage,
  events: TimelineEvents,
})

export const Timeline = TimelineDef.make({
  init: $ => $.set(timelineChannels.of($.props.panel).current()),
  subscriptions: $ => [Subscription.make('facts', timelineChannels.of($.props.panel).changes.pipe(Stream.map(facts => TimelineMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => $.set(facts),
    ToggledTool: ($, { callId }) => $.emit(TimelineEvents.ToggledTool({ callId })),
    ShowedEarlier: $ => $.emit(TimelineEvents.ShowedEarlier()),
    SharedAsDraft: ($, { messageId, text }) => $.emit(TimelineEvents.SharedAsDraft({ messageId, text })),
  },
  view: (h, facts) => {
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)

    const steerView = (steer: SteerStatus) =>
      h.p
        .class(styles.steerStatus)
        .attr('data-part', 'steer-status')
        .attr('data-state', steer.state)
        .attr('data-mode', steer.mode)
        .children(steerWords[steer.state][steer.mode])

    /** "Share as draft" under a posted message, while the drafts plugin is on: quiet until the message is hovered or focused. */
    const shareView = (messageId: string, text: string) =>
      !facts.shareDraft || messageId === '' || text.trim() === ''
        ? []
        : [
            h.button
              .attr('type', 'button')
              .class(styles.share)
              .attr('data-part', 'share-draft')
              .attr('data-message', messageId)
              .on('click', TimelineMessage.SharedAsDraft({ messageId, text }))
              .children('Share as draft'),
          ]

    /** A sent message's files: images as thumbnails once loaded, everything else as a chip with its name and size. */
    const filesView = (files: ReadonlyArray<FileRef>) =>
      h.div
        .class(styles.files)
        .attr('data-part', 'message-files')
        .children(
          ...files.map(file => {
            const thumb = facts.thumbs[file.uri]
            if (Attachments.isImage(file.mediaType))
              return thumb === undefined || thumb === ''
                ? h.div.key(file.uri).class(styles.placeholder).attr('aria-label', file.name).attr('data-part', 'file-loading')
                : h.img.key(file.uri).class(styles.image).attr('src', thumb).attr('alt', file.name).attr('title', file.name).attr('data-part', 'file-image')
            return h.span
              .key(file.uri)
              .class(styles.chip)
              .attr('data-part', 'file-chip')
              .attr('title', file.mediaType)
              .children(
                h.span.class(styles.chipName).children(file.name),
                ...(file.size === undefined ? [] : [h.span.class(styles.chipMeta).children(Attachments.sizeLabel(file.size))]),
              )
          }),
        )

    const toolView = (row: Extract<Item, { _tag: 'Tool' }>) => {
      const open = facts.expanded.includes(row.callId)
      const bodyId = id(`tool-${row.callId}`)
      /** The state's dot: `title` for a pointer, the word for a screen reader only where the row does not say it. */
      const dot = h.span
        .class(toolDots[row.status])
        .attr('title', statusWords[row.status])
        .attr('aria-hidden', labelled[row.status] ? 'true' : undefined)
        .children(...(labelled[row.status] ? [] : [h.span.class(srOnly).children(statusWords[row.status])]))
      const head = h.button
        .attr('type', 'button')
        .class(styles.toolHead)
        .attr('data-part', 'tool-head')
        .attr('aria-expanded', open ? 'true' : 'false')
        .attr('aria-controls', bodyId)
        .on('click', TimelineMessage.ToggledTool({ callId: row.callId }))
        .children(
          dot,
          ...(labelled[row.status]
            ? [h.span.class(styles.toolStatus).attr('data-part', 'tool-status').attr('data-status', row.status).children(statusWords[row.status])]
            : []),
          h.span.class(styles.toolName).children(Format.toolLabel(row.tool)),
          h.span.class(classes(styles.toolArgs, truncate)).children(Format.summarizeInput(row.input)),
          h.span.class(iconMasks.chevron).attr('data-part', 'tool-chevron').attr('aria-hidden', 'true'),
        )
      // Plugin details beside the row's head (`timeline.tool.meta`), outside its button.
      const meta = slotItems(h, { slot: 'timeline.tool.meta', params: { threadId: facts.threadId, callId: row.callId }, key: `meta:${row.callId}` })
      const card = slotItems(h, { slot: `timeline.card:${row.tool}`, params: { threadId: facts.threadId, callId: row.callId }, key: `card:${row.callId}` })
      return [
        h.div
          .key(row.key)
          .class(styles.tool)
          .attr('data-part', 'tool')
          .attr('data-status', row.status)
          .children(
            meta.length === 0
              ? head
              : h.div.class(styles.toolHeadRow).children(
                  head,
                  h.span
                    .class(styles.toolMeta)
                    .attr('data-part', 'tool-meta')
                    .children(...meta),
                ),
            open
              ? h.div
                  .attr('id', bodyId)
                  .class(styles.toolBody)
                  .attr('data-part', 'tool-body')
                  .children(
                    h.pre.class(styles.toolPre).children(Format.prettyJson(row.input)),
                    ...(row.result === undefined
                      ? []
                      : [h.pre.class(classes(styles.toolPre, row.result.isError && styles.toolError)).children(Format.prettyJson(row.result.output))]),
                  )
              : h.div.attr('id', bodyId).attr('hidden', ''),
          ),
        ...(card.length === 0 ? [] : [h.div.key(`${row.key}:card`).children(...card)]),
      ]
    }

    const itemView = (item: Item): View.Children<typeof TimelineMessage.Type> => {
      switch (item._tag) {
        case 'User':
          return [
            h.div
              .key(item.key)
              .class(classes(styles.turnUser, 'group'))
              .attr('data-turn', 'user')
              .children(
                ...(item.author === undefined ? [] : [h.p.class(styles.author).children(item.author)]),
                ...(item.files.length === 0 ? [] : [filesView(item.files)]),
                ...(item.text === '' ? [] : [h.div.class(styles.bubble).children(item.text)]),
                ...(item.steer === undefined ? [] : [steerView(item.steer)]),
                ...shareView(item.messageId, item.text),
              ),
          ]
        case 'Prose':
          return [
            h.div
              .key(item.key)
              .class(classes(styles.turnAgent, 'group'))
              .attr('data-turn', 'agent')
              .attr('id', item.live ? id('thread-streaming') : undefined)
              .attr('aria-busy', item.live ? 'true' : undefined)
              .children(
                ...(item.author === undefined ? [] : [h.p.class(styles.author).children(item.author)]),
                h.div.class(classes(prose, item.live && styles.liveCaret)).children(...markdownNodes(h, item.text)),
                ...(item.live ? [] : shareView(item.messageId, item.text)),
              ),
          ]
        case 'Tool':
          return toolView(item)
        case 'Notice':
          return [h.p.key(item.key).class(styles.notice).children(item.text)]
        case 'TurnEnd': {
          const footer = slotItems(h, { slot: 'timeline.turn.footer', params: { threadId: facts.threadId, runId: item.runId }, key: `footer:${item.runId}` })
          return footer.length === 0
            ? []
            : [
                h.div
                  .key(item.key)
                  .class(styles.turnFooter)
                  .attr('data-part', 'turn-footer')
                  .children(...footer),
              ]
        }
      }
    }

    return h.div
      .attr('id', id('messages'))
      .class(styles.timeline)
      .attr('role', 'log')
      .attr('aria-label', 'Conversation')
      .children(
        ...(facts.earlier
          ? [
              h.div
                .key('earlier')
                .class(classes(styles.earlier, phoneTargets))
                .children(
                  h.button
                    .attr('type', 'button')
                    .attr('id', id('timeline-earlier'))
                    .class(buttonClasses.secondarySm)
                    .on('click', TimelineMessage.ShowedEarlier())
                    .children('Show earlier messages'),
                ),
            ]
          : []),
        ...facts.items.flatMap(itemView),
      )
  },
})
