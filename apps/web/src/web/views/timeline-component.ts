import { Command, Mount, Subscription, UiSchema, type View } from '@effect/ui'
import { Mentions, type MentionSpan } from '@maocode/runtime-contracts/mention-tokens'
import { ToolViews } from '@maocode/runtime-contracts/tool-view'
import { Html } from '@effect/ui/html'
import { PreviewCard, type PreviewCardTriggerElement } from '@effect/ui-kit'
import { Clock, Effect, Queue, Schema, Stream } from 'effect'
import { classes, phoneTargets, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { registryVersions, slotItems } from '../effect-ui/slot-items.ts'
import { Format } from '../format.ts'
import { iconMasks, isMask } from '../icons.ts'
import { pageRegistry } from '../shell/page-registry.ts'
import { prose } from '../markdown-blocks.ts'
import { type FileRef, type Item, MessageLines, type SteerStatus, type ToolRow } from '../timeline.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { copyText } from '@maocode/web-plugin/clipboard'
import { Attachments } from './attachments.ts'
import { chipStyles, type MentionFace, MentionChips, MentionLabels } from './mention-chips.ts'
import { MentionLabelReads } from './mention-labels.ts'
import { type MarkdownRefs, markdownNodes, refNodes } from './markdown-view.ts'
import { TimelineFacts, timelineChannels } from './timeline-facts.ts'

/**
 * A thread tab's timeline as an Effect UI component (`plans/30-effect-ui.md`, phase 3): user bubbles, answers drawn as
 * Markdown, one row per tool call that opens to its input and result, the steering notes, the "Show earlier messages"
 * row, and the plugin slots under a tool row, beside its head and after a finished turn. The thread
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
  /** A long message's "Show all N lines" or "Show less". */
  ToggledLines: { messageId: Schema.String },
  ShowedEarlier: {},
  OpenedImage: { uri: Schema.String },
  /** A second passed while the turn works: the "Working for 12s" clock reads it. */
  Ticked: { now: Schema.Number },
  /** The page's plugin UI changed (a tool view or a card arrived): the rows read the registry again. */
  RegistryChanged: { version: Schema.Number },
  /** Copy on a message: its text onto the clipboard, the row says "Copied" until another copy. */
  Copied: { key: Schema.String, text: Schema.String },
  CopyAnswered: { key: Schema.String, copied: Schema.Boolean },
  /** The pointer or focus reached an image a message names: the preview card shows that one. */
  HoveredImage: { uri: Schema.String },
  /** The preview card asked to open, for the trigger it names, or to close. */
  RequestedPreview: { trigger: Schema.NullOr(Schema.String) },
  ClosedPreview: {},
  /** A plugin's inline item (a revision chip) asked for a panel. */
  OpenedPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.String) },
  /** A quote of a sent message was pressed: the passage it quotes scrolls into view, washed for a moment. */
  RevealedQuote: { root: Schema.String, text: Schema.String, messageId: Schema.String },
  /** Whether the quoted passage is still drawn: a quote of a message the timeline no longer holds says so. */
  QuoteShown: { found: Schema.Boolean },
  /** What the references the person's messages name turned out to be: their chips redraw with it. */
  LabeledMentions: { labels: MentionLabels },
})

/** The clipboard write behind a message's Copy: typed, so a replay or a test reads which message it copied. */
export const CopyMessage = Command.make('CopyMessage', { args: { key: Schema.String, text: Schema.String } }, ({ key, text }) =>
  Effect.map(copyText(text), copied => TimelineMessage.CopyAnswered({ key, copied })),
)

/**
 * Scrolls the tab's timeline (`root`, its scroller's id) to a quoted passage and washes it (`QuoteMarks.reveal`). The
 * marking code loads with the first quote pressed, so a thread that quotes nothing never carries it.
 */
export const RevealQuote = Command.make(
  'RevealQuote',
  { args: { root: Schema.String, text: Schema.String, messageId: Schema.String } },
  ({ root, text, messageId }) =>
    Effect.promise(() => import('@maocode/web-plugin/quote-marks')).pipe(
      Effect.map(({ QuoteMarks }) => {
        const scroller = document.getElementById(root)
        return TimelineMessage.QuoteShown({ found: scroller !== null && QuoteMarks.reveal({ root: scroller, text, messageId }) })
      }),
    ),
)

/** What the timeline asks the thread view to do: the same messages its Foldkit rows sent. */
export const TimelineEvents = UiSchema.TaggedEnum({
  ToggledTool: { callId: Schema.String },
  ShowedEarlier: {},
  /** A sent image's thumbnail, or an image a message names, was pressed: the thread view opens it in the gallery. */
  OpenedImage: { uri: Schema.String },
  /** An image a message names is about to be previewed: the thread view reads it if it has not yet. */
  PreviewedImage: { uri: Schema.String },
  /** A plugin's inline item asked for a panel (`IslandEvents.OpenPanel`): the shell opens it beside the thread. */
  OpenedPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.String) },
})

/**
 * The page before the loaded rows, read as the reader nears the top: an observer on the "Show earlier messages" row
 * inside the thread's scroll box. The box scrolls from its end (column-reverse), so rows drawn above keep the one
 * under the reader's eye where it was. The row is keyed by the oldest row it sits above, so each page mounts a fresh
 * observer, which reports at once when the page that arrived still leaves the row in reach.
 */
export const ReachTop = Mount.makeStream('TimelineReachTop', { args: {} }, (row: Element) =>
  Stream.callback<void>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new IntersectionObserver(
          entries => {
            if (entries.some(entry => entry.isIntersecting)) Queue.offerUnsafe(queue, undefined)
          },
          { root: row.closest('[id^="thread-scroll"]'), rootMargin: '600px 0px 0px 0px' },
        )
        observer.observe(row)
        return observer
      }),
      observer => Effect.sync(() => observer.disconnect()),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)

/** One mount value for every draw: a fresh one each render would observe again. */
const reachTop = ReachTop({}).pipe(Mount.map(() => TimelineMessage.ShowedEarlier()))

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
  /** A long message folded to its first lines (DSH's r10-img8): the last of them fade out above "Show all N lines". */
  foldedBubble: css.class({
    // `MessageLines.fold` lines: the stylesheet is extracted at build time, so the number is written out.
    maxHeight: '12lh',
    overflow: 'hidden',
    // A mask reads only the alpha: any opaque token draws the lines, and the last three fade to nothing.
    $raw: { maskImage: 'linear-gradient(to bottom, var(--mao-color-fg) calc(100% - 3lh), transparent)' },
  }),
  lines: css.class({
    minHeight: '24px',
    marginTop: 0.5,
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: '44px' },
  }),
  turnAgent: css.class({ minWidth: 0 }),
  quotes: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    alignSelf: 'stretch',
    margin: 0,
    marginBottom: 0.5,
    padding: 0,
    listStyle: 'none',
  }),
  // A link back into the thread: the accent edge says where it leads, the passage reads quieter than the comment.
  quote: css.class({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr)',
    columnGap: 1,
    rowGap: 0.25,
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '36px',
    paddingBlock: 0.75,
    paddingInline: 1.25,
    borderWidth: 0,
    borderLeftWidth: '2px',
    borderStyle: 'solid',
    borderColor: 'accent',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    lineHeight: 'tight',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-active' },
    phone: { minHeight: '44px' },
  }),
  quoteNumber: css.class({ gridRow: 'span 2', fontFamily: 'mono', fontSize: 'xs', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  quoteText: css.class({
    // Two lines of the passage, cut: the full text is one press away in the thread.
    maxHeight: '3em',
    overflow: 'hidden',
    color: 'fg-muted',
    overflowWrap: 'anywhere',
    '&::before': { content: '"“"' },
    '&::after': { content: '"”"' },
  }),
  quoteComment: css.class({ gridColumn: '2', color: 'fg', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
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
  toolMeta: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    flex: 'none',
    marginLeft: 'auto',
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  turnFooter: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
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
  toolResult: css.class({ flex: 'none', maxWidth: '40%', color: 'fg-subtle', fontSize: 'xs' }),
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
  imageButton: css.class({ display: 'block', padding: 0, border: 0, borderRadius: 'lg', backgroundColor: 'transparent', cursor: 'zoom-in' }),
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
  /** An image a message names (DSH's r5-img2): link-coloured, a dotted underline, its glyph before the label. */
  imageRef: css.class({
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: 0.5,
    color: 'accent-ink',
    textDecoration: 'underline',
    textDecorationStyle: 'dotted',
    textUnderlineOffset: '3px',
    cursor: 'zoom-in',
    '& code': { color: 'inherit' },
    '& > [data-part="image-ref-icon"]': { alignSelf: 'center', width: '14px', height: '14px' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px', borderRadius: 'xs' },
  }),
  previewPositioner: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible', outline: 'none' }),
  previewPopup: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    width: 'min(344px, 90vw)',
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'xl',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    outline: 'none',
  }),
  previewImage: css.class({
    display: 'block',
    width: '100%',
    maxHeight: '240px',
    objectFit: 'contain',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
  }),
  previewEmpty: css.class({
    display: 'grid',
    placeItems: 'center',
    height: '180px',
    paddingInline: 2,
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'sm',
    textAlign: 'center',
  }),
  previewName: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  chipMeta: css.class({ flex: 'none', whiteSpace: 'nowrap' }),
  /** Under a message: its time and Copy, quiet until the message is hovered or focused (always on touch and the last answer). */
  actions: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '24px',
    marginTop: 0.5,
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    opacity: 0,
    transitionProperty: 'opacity',
    transitionDuration: 'fast',
    _groupHover: { opacity: 1 },
    '&:focus-within, &[data-last="true"]': { opacity: 1 },
    '[data-turn="user"] > &': { justifyContent: 'flex-end' },
    touch: { opacity: 1 },
    phone: { opacity: 1 },
  }),
  action: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '24px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
  divider: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    margin: 0,
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    '&::before, &::after': { content: '""', flex: 1, height: '1px', backgroundColor: 'border' },
  }),
  // The divider in the accent: where the reader stopped reading, not a time.
  since: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    margin: 0,
    color: 'accent',
    fontSize: 'xs',
    fontWeight: 'medium',
    '&::before, &::after': { content: '""', flex: 1, height: '1px', backgroundColor: 'accent' },
  }),
  // DSH's working line: a label that pulses while the turn runs (static under reduced motion).
  working: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0, margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  // Live state pulses its opacity, the one loop DESIGN.md allows; the text keeps its contrast at every frame's peak.
  workingLabel: css.class({ flex: 'none', color: 'fg', animation: 'pulse 1.6s ease-in-out infinite' }),
  workingClock: css.class({ flex: 'none', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  workingThought: css.class({ minWidth: 0, color: 'fg-subtle', fontStyle: 'italic' }),
  /** The fold and thought rows: one quiet line, a chevron that turns when open. */
  foldHead: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    alignSelf: 'flex-start',
    minHeight: '28px',
    marginLeft: '-1',
    paddingBlock: 0.25,
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '& > [data-part="fold-chevron"]': {
      flex: 'none',
      width: '14px',
      height: '14px',
      color: 'fg-subtle',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
    },
    '&[aria-expanded="true"] > [data-part="fold-chevron"]': { transform: 'rotate(90deg)' },
    phone: { minHeight: '44px' },
  }),
  foldFailed: css.class({ color: 'danger-ink', '&::before': { content: '"· "', color: 'fg-subtle' } }),
  thoughtBody: css.class({
    margin: 0,
    marginLeft: 0.5,
    paddingLeft: 2,
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
    color: 'fg-muted',
    fontSize: 'sm',
    whiteSpace: 'pre-wrap',
  }),
}

/** "12s", "1m 12s", "1h 3m": how long a turn worked, as DSH writes it. */
const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** "21:40" today, "Yesterday 21:40", "Dec 1, 21:40" this year, "Dec 1, 2025, 21:40" before: DSH's date-aware clock. */
const clockOf = (at: number, now: number): string => {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  const today = new Date(now)
  if (date.toDateString() === today.toDateString()) return time
  const yesterday = new Date(now - 86_400_000)
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`
  const day = date.toLocaleDateString(
    undefined,
    date.getFullYear() === today.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
  )
  return `${day}, ${time}`
}

/** A divider names the day too, even today: "Today 21:40". */
const dividerOf = (at: number, now: number): string => {
  const clock = clockOf(at, now)
  return /^\d/u.test(clock) ? `Today ${clock}` : clock
}

/** The image preview card: the image it shows, whether it is open and the trigger it is placed against. */
const Preview = Schema.Struct({ uri: Schema.String, open: Schema.Boolean, trigger: Schema.NullOr(Schema.String) })

const TimelineModel = Schema.Struct({
  facts: TimelineFacts,
  now: Schema.Number,
  copied: Schema.String,
  registry: Schema.Number,
  preview: Preview,
  /** What each reference the person's messages name turned out to be, by `MentionChips.key`. */
  mentionLabels: MentionLabels,
})

/** The references the person's messages name that the model has no label for yet: a file needs none. */
const unlabelled = (model: typeof TimelineModel.Type): ReadonlyArray<MentionSpan> => {
  const seen = new Set<string>()
  return model.facts.items.flatMap(item =>
    item._tag === 'User'
      ? Mentions.spans(item.text).filter(span => {
          const key = MentionChips.key(span)
          if (span.kind === 'file' || model.mentionLabels[key] !== undefined || seen.has(key)) return false
          seen.add(key)
          return true
        })
      : [],
  )
}

/** An http(s) image is drawn from its address; a workspace path or an artifact from what the thread view read. */
const sourceOf = (facts: TimelineFacts, uri: string): string => (/^https?:\/\//iu.test(uri) ? uri : (facts.thumbs[uri] ?? ''))

/** A DOM id from a row key and a counter: keys hold `:`, which a selector would have to escape. */
const domId = (text: string) => text.replaceAll(/[^\w-]/gu, '-')

/** Every registration on the page's registry: plugin UI loads after the first frame, and the rows redraw with it. */
const registryChanges = registryVersions.pipe(Stream.map(version => TimelineMessage.RegistryChanged({ version })))

const TimelineDef = Html.component({
  name: 'Timeline',
  props: TimelineProps,
  model: TimelineModel,
  message: TimelineMessage,
  events: TimelineEvents,
})

export const Timeline = TimelineDef.make({
  init: $ =>
    $.set({
      facts: timelineChannels.of($.props.panel).current(),
      now: Date.now(),
      copied: '',
      registry: pageRegistry.version(),
      preview: { uri: '', open: false, trigger: null },
      mentionLabels: {},
    }),
  subscriptions: $ => {
    const unread = unlabelled($.model)
    return [
      Subscription.make('registry', registryChanges),
      Subscription.make('facts', timelineChannels.of($.props.panel).changes.pipe(Stream.map(facts => TimelineMessage.Received({ facts })))),
      // The clock runs only while a turn works: an idle thread costs no timer.
      $.model.facts.items.some(item => item._tag === 'Working')
        ? Subscription.make(
            'working-clock',
            Stream.tick('1 second').pipe(Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, now => TimelineMessage.Ticked({ now })))),
          )
        : false,
      // The labels of the references nobody has read yet: one read, restarted when another message names a new one.
      unread.length === 0
        ? false
        : Subscription.make(
            `mention-labels:${unread.map(MentionChips.key).join(' ')}`,
            Stream.fromEffect(MentionLabelReads.resolve(unread)).pipe(Stream.map(labels => TimelineMessage.LabeledMentions({ labels }))),
          ),
    ]
  },
  update: {
    Received: ($, { facts }) => $.evolve({ facts }),
    Ticked: ($, { now }) => $.evolve({ now }),
    RegistryChanged: ($, { version }) => $.evolve({ registry: version }),
    Copied: ($, { key, text }) => $.run(CopyMessage.make({ key, text })),
    CopyAnswered: ($, { key, copied }) => $.evolve({ copied: copied ? key : '' }),
    ToggledTool: ($, { callId }) => $.emit(TimelineEvents.ToggledTool({ callId })),
    ToggledLines: ($, { messageId }) => $.emit(TimelineEvents.ToggledTool({ callId: MessageLines.key(messageId) })),
    ShowedEarlier: $ => $.emit(TimelineEvents.ShowedEarlier()),
    OpenedImage: ($, { uri }) => $.evolve({ preview: { ...$.model.preview, open: false } }).emit(TimelineEvents.OpenedImage({ uri })),
    HoveredImage: ($, { uri }) =>
      $.model.preview.uri === uri ? $.evolve({}) : $.evolve({ preview: { ...$.model.preview, uri } }).emit(TimelineEvents.PreviewedImage({ uri })),
    RequestedPreview: ($, { trigger }) => $.evolve({ preview: { ...$.model.preview, open: $.model.preview.uri !== '', trigger } }),
    ClosedPreview: $ => $.evolve({ preview: { ...$.model.preview, open: false } }),
    OpenedPanel: ($, { kind, params }) => $.emit(TimelineEvents.OpenedPanel({ kind, params })),
    RevealedQuote: ($, { root, text, messageId }) => $.run(RevealQuote.make({ root, text, messageId })),
    QuoteShown: $ => $.evolve({}),
    LabeledMentions: ($, { labels }) => $.evolve({ mentionLabels: { ...$.model.mentionLabels, ...labels } }),
  },
  view: (h, model) => {
    const facts = model.facts
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)

    /** One of the preview card's triggers, by its DOM id: the card is placed against the one it opens for. */
    type Trigger = (triggerId: string) => PreviewCardTriggerElement<typeof TimelineMessage.Type>

    /**
     * What one message names, drawn (`markdown-view.ts` `MarkdownRefs`): a token as the items plugins put in
     * `markdown.inline:<scheme>` (the revision chip), an image as its preview's trigger. Each ref takes the message's key
     * and its place in the message, so a ref keeps its instance while the answer streams.
     */
    const refsOf = (itemKey: string, triggerOf: Trigger): MarkdownRefs<typeof TimelineMessage.Type> => {
      let index = 0
      return {
        token: ({ scheme, value }) => {
          index += 1
          const items = slotItems(h, {
            slot: `markdown.inline:${scheme}`,
            params: { threadId: facts.threadId, value },
            key: `${itemKey}:ref-${index}`,
            inline: true,
            onEmit: event =>
              event._tag === 'OpenPanel'
                ? TimelineMessage.OpenedPanel({
                    kind: event.kind,
                    params: Object.fromEntries(
                      Object.entries(event.params).map(([name, value]) => [name, typeof value === 'string' ? value : JSON.stringify(value)]),
                    ),
                  })
                : undefined,
          })
          return items.length === 0 ? null : items
        },
        image: (image, label) => {
          index += 1
          return [
            triggerOf(domId(`${id('image-ref')}-${itemKey}-${index}`))
              .attr('role', 'button')
              .attr('tabindex', '0')
              .attr('data-image-ref', image.uri)
              .attr('aria-label', `Open ${image.name}`)
              .class(styles.imageRef)
              .on('mouseenter', TimelineMessage.HoveredImage({ uri: image.uri }))
              .on('focus', TimelineMessage.HoveredImage({ uri: image.uri }))
              .on('click', TimelineMessage.OpenedImage({ uri: image.uri }))
              .on('keydown', ({ key }) => (key === 'Enter' || key === ' ' ? TimelineMessage.OpenedImage({ uri: image.uri }) : undefined))
              .children(h.span.class(iconMasks.image).attr('data-part', 'image-ref-icon').attr('aria-hidden', 'true'), ...label),
          ]
        },
      }
    }

    /** The image the preview card shows (DSH's r5-img2): in ~320 px, its name under it; why when it could not be read. */
    const previewBody = () => {
      const uri = model.preview.uri
      const src = uri === '' ? '' : sourceOf(facts, uri)
      const problem = facts.unreadable[uri]
      const name =
        uri
          .replace(/[?#].*$/u, '')
          .split('/')
          .at(-1) ?? uri
      const image = () => {
        if (problem !== undefined) return h.div.class(styles.previewEmpty).attr('role', 'alert').children(problem)
        if (src === '') return h.div.class(styles.previewEmpty).attr('aria-busy', 'true').children('Reading the image…')
        return h.img.class(styles.previewImage).attr('src', src).attr('alt', name)
      }
      return [image(), h.p.class(styles.previewName).attr('data-part', 'image-preview-name').children(name)]
    }

    /** A reference the person picked, as the chip the composer drew it with; a thread's chip opens that thread. */
    const chipView = (span: MentionSpan) => {
      const face: MentionFace = MentionChips.faceOf(span, model.mentionLabels[MentionChips.key(span)])
      const mark =
        face.mark._tag === 'Icon'
          ? h.span.class(classes(face.mark.mask, chipStyles.icon)).attr('aria-hidden', 'true')
          : h.span
              .class(classes(chipStyles.tile, face.mark.tile))
              .attr('aria-hidden', 'true')
              .children(face.mark.mask === '' ? face.mark.letter : h.span.class(classes(face.mark.mask, chipStyles.tileMark)))
      const words = [
        mark,
        h.span.class(chipStyles.label).children(face.label),
        ...(face.detail === '' ? [] : [h.span.class(chipStyles.detail).children(face.detail)]),
      ]
      if (span.kind === 'thread' && face.state !== 'unknown')
        return h.button
          .attr('type', 'button')
          .class(classes(chipStyles.chip, chipStyles.action))
          .attr('data-mention-chip', span.kind)
          .attr('data-mention-target', span.target)
          .attr('data-state', face.state)
          .attr('title', face.tip)
          .attr('aria-label', `Open thread ${face.label}`)
          .on('click', TimelineMessage.OpenedPanel({ kind: 'thread', params: { threadId: span.target } }))
          .children(...words)
      return h.span
        .class(chipStyles.chip)
        .attr('data-mention-chip', span.kind)
        .attr('data-mention-target', span.target)
        .attr('data-state', face.state)
        .attr('title', face.tip)
        .children(...words)
    }

    /** A person's message: its text with its refs drawn, and each reference it picked as a chip. */
    const userText = (text: string, refs: MarkdownRefs<typeof TimelineMessage.Type>): View.Children<typeof TimelineMessage.Type> => {
      const pieces: Array<View.Children<typeof TimelineMessage.Type>[number]> = []
      let at = 0
      for (const span of Mentions.spans(text)) {
        pieces.push(...refNodes(text.slice(at, span.start), refs), chipView(span))
        at = span.end
      }
      pieces.push(...refNodes(text.slice(at), refs))
      return pieces
    }

    const steerView = (steer: SteerStatus) =>
      h.p
        .class(styles.steerStatus)
        .attr('data-part', 'steer-status')
        .attr('data-state', steer.state)
        .attr('data-mode', steer.mode)
        .children(steerWords[steer.state][steer.mode])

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
                : h.button
                    .key(file.uri)
                    .attr('type', 'button')
                    .class(styles.imageButton)
                    .attr('data-part', 'file-image')
                    .attr('aria-label', `Open ${file.name}`)
                    .on('click', TimelineMessage.OpenedImage({ uri: file.uri }))
                    .children(h.img.class(styles.image).attr('src', thumb).attr('alt', file.name).attr('title', file.name))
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
      // The plugin that owns the tool says how its row reads (`ToolView`); a tool nobody describes gets the generic row.
      const view = pageRegistry.toolView(row.tool)
      const resultLine = view === undefined || row.result === undefined ? '' : ToolViews.result(view, { input: row.input, output: row.result.output })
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
          ...(view?.icon === undefined || !isMask(view.icon)
            ? []
            : [h.span.class(iconMasks[view.icon]).attr('data-part', 'tool-icon').attr('aria-hidden', 'true')]),
          h.span.class(styles.toolName).children(view === undefined ? Format.toolLabel(row.tool) : view.label),
          h.span.class(classes(styles.toolArgs, truncate)).children(view === undefined ? Format.summarizeInput(row.input) : ToolViews.summary(view, row)),
          ...(resultLine === '' ? [] : [h.span.class(classes(styles.toolResult, truncate)).attr('data-part', 'tool-result').children(resultLine)]),
          h.span.class(iconMasks.chevron).attr('data-part', 'tool-chevron').attr('aria-hidden', 'true'),
        )
      // Plugin details beside the row's head (`timeline.tool.meta`), outside its button.
      const meta = slotItems(h, {
        slot: 'timeline.tool.meta',
        params: { threadId: facts.threadId, callId: row.callId, at: String(row.at) },
        key: `meta:${row.callId}`,
      })
      const card = slotItems(h, { slot: `timeline.card:${row.tool}`, params: { threadId: facts.threadId, callId: row.callId }, key: `card:${row.callId}` })
      // The opened row: the tool's own body when its plugin draws one, the call's JSON otherwise. The call travels with
      // the slot: the page holds it already, and the body decodes it with the tool's own contract.
      const body = open
        ? slotItems(h, {
            slot: `timeline.tool.body:${row.tool}`,
            params: {
              threadId: facts.threadId,
              callId: row.callId,
              tool: row.tool,
              input: JSON.stringify(row.input),
              output: row.result === undefined ? '' : JSON.stringify(row.result.output),
              isError: row.result?.isError === true ? 'true' : 'false',
            },
            key: `body:${row.callId}`,
          })
        : []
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
                    ...(body.length > 0
                      ? body
                      : [
                          h.pre.class(styles.toolPre).children(Format.prettyJson(row.input)),
                          ...(row.result === undefined
                            ? []
                            : [h.pre.class(classes(styles.toolPre, row.result.isError && styles.toolError)).children(Format.prettyJson(row.result.output))]),
                        ]),
                  )
              : h.div.attr('id', bodyId).attr('hidden', ''),
          ),
        ...(card.length === 0 ? [] : [h.div.key(`${row.key}:card`).children(...card)]),
      ]
    }

    /** The newest finished answer keeps its actions in view, as DSH's latest turn does. */
    const lastProse = facts.items.findLast(item => item._tag === 'Prose' && !item.live)?.key ?? ''

    /**
     * A message's Copy and what plugins put beside it (`timeline.message.meta`: its time, from the timestamps plugin),
     * DSH's MessageIconActions: the meta before Copy on a person's message, after on an answer.
     */
    const actionsView = (item: { readonly key: string; readonly messageId: string; readonly text: string; readonly at: number }, side: 'user' | 'agent') => {
      const copied = model.copied === item.key
      const clock =
        item.at === 0
          ? []
          : slotItems(h, {
              slot: 'timeline.message.meta',
              params: { threadId: facts.threadId, messageId: item.messageId, at: String(item.at) },
              key: `message-meta:${item.key}`,
              inline: true,
            })
      const copy = h.button
        .attr('type', 'button')
        .class(styles.action)
        .attr('data-part', 'copy-message')
        .attr('data-copy', item.key)
        .attr('aria-label', copied ? 'Copied' : 'Copy message')
        .attr('title', copied ? 'Copied' : 'Copy')
        .on('click', TimelineMessage.Copied({ key: item.key, text: item.text }))
        .children(h.span.class(copied ? iconMasks.check : iconMasks.copy).attr('aria-hidden', 'true'), copied ? 'Copied' : '')
      return h.div
        .class(styles.actions)
        .attr('data-part', 'message-actions')
        .attr('data-last', item.key === lastProse ? 'true' : 'false')
        .children(...(side === 'user' ? [...clock, copy] : [copy, ...clock]))
    }

    /**
     * The passages a sent message quotes, with the person's comments (annotations, DSH's quote blocks): numbered, the
     * passage cut to two lines, the comment under it. Pressing one shows the passage where the thread says it.
     */
    const quotesView = (quotes: Extract<Item, { readonly _tag: 'User' }>['quotes']) =>
      h.ol
        .class(styles.quotes)
        .attr('data-part', 'message-quotes')
        .attr('aria-label', quotes.length === 1 ? 'One annotation' : `${quotes.length.toString()} annotations`)
        .children(
          ...quotes.map((quote, index) => {
            const number = (index + 1).toString()
            return h.li.key(`${number}:${quote.text}`).children(
              h.button
                .attr('type', 'button')
                .class(styles.quote)
                .attr('data-part', 'message-quote')
                .attr('aria-label', `Show annotation ${number} in the thread: ${quote.text}`)
                .on('click', TimelineMessage.RevealedQuote({ root: id('thread-scroll'), text: quote.text, messageId: quote.messageId }))
                .children(
                  h.span.class(styles.quoteNumber).children(number),
                  h.span.class(styles.quoteText).children(quote.text),
                  quote.comment === '' ? null : h.span.class(styles.quoteComment).children(quote.comment),
                ),
            )
          }),
        )

    const itemView = (item: Item, triggerOf: Trigger): View.Children<typeof TimelineMessage.Type> => {
      switch (item._tag) {
        case 'User': {
          const lineCount = item.text.split('\n').length
          const foldable = lineCount > MessageLines.fold
          const unfolded = facts.expanded.includes(MessageLines.key(item.messageId))
          const textId = id(`msg-${item.messageId}-text`)
          return [
            h.div
              .key(item.key)
              .attr('id', id(`msg-${item.messageId}`))
              .class(classes(styles.turnUser, 'group'))
              .attr('data-turn', 'user')
              .attr('data-message-id', item.messageId)
              .children(
                ...(item.author === undefined ? [] : [h.p.class(styles.author).children(item.author)]),
                ...(item.files.length === 0 ? [] : [filesView(item.files)]),
                ...(item.quotes.length === 0 ? [] : [quotesView(item.quotes)]),
                ...(item.text === ''
                  ? []
                  : [
                      h.div
                        .attr('id', foldable ? textId : undefined)
                        .class(styles.bubble)
                        .children(
                          ...(foldable && !unfolded
                            ? [
                                h.div
                                  .class(styles.foldedBubble)
                                  .attr('data-part', 'message-folded')
                                  .children(...userText(item.text, refsOf(item.key, triggerOf))),
                              ]
                            : userText(item.text, refsOf(item.key, triggerOf))),
                        ),
                    ]),
                ...(foldable
                  ? [
                      h.button
                        .attr('type', 'button')
                        .class(styles.lines)
                        .attr('data-part', 'message-lines')
                        .attr('aria-expanded', unfolded ? 'true' : 'false')
                        .attr('aria-controls', textId)
                        .on('click', TimelineMessage.ToggledLines({ messageId: item.messageId }))
                        .children(unfolded ? 'Show less' : `Show all ${lineCount} lines`),
                    ]
                  : []),
                ...(item.steer === undefined ? [] : [steerView(item.steer)]),
                ...(item.text === '' ? [] : [actionsView(item, 'user')]),
              ),
          ]
        }
        case 'Prose':
          return [
            h.div
              .key(item.key)
              .class(classes(styles.turnAgent, 'group'))
              .attr('data-turn', 'agent')
              .attr('data-message-id', item.live ? undefined : item.messageId)
              .attr('id', item.live ? id('thread-streaming') : undefined)
              .attr('aria-busy', item.live ? 'true' : undefined)
              .children(
                ...(item.author === undefined ? [] : [h.p.class(styles.author).children(item.author)]),
                h.div.class(classes(prose, item.live && styles.liveCaret)).children(...markdownNodes(h, item.text, refsOf(item.key, triggerOf))),
                ...(item.live ? [] : [actionsView(item, 'agent')]),
              ),
          ]
        case 'Tool':
          return toolView(item)
        case 'Notice':
          return [h.p.key(item.key).class(styles.notice).children(item.text)]
        case 'Divider':
          return [h.p.key(item.key).class(styles.divider).attr('data-part', 'divider').children(dividerOf(item.at, model.now))]
        case 'Since':
          return [h.p.key(item.key).class(styles.since).attr('data-part', 'since').attr('role', 'separator').children('Since you left')]
        case 'Working':
          return [
            h.p
              .key(item.key)
              .attr('id', id('thread-working'))
              .class(styles.working)
              .attr('data-part', 'working')
              .attr('role', 'status')
              .children(
                h.span.class(styles.workingLabel).children('Working'),
                h.span.class(styles.workingClock).children(item.since === 0 ? '' : `for ${elapsed(Math.max(0, model.now - item.since))}`),
                ...(item.thought === '' ? [] : [h.span.class(classes(styles.workingThought, truncate)).children(item.thought)]),
              ),
          ]
        case 'Fold':
          return [
            h.button
              .key(item.key)
              .attr('type', 'button')
              .class(styles.foldHead)
              .attr('data-part', 'fold')
              .attr('data-run', item.runId)
              .attr('aria-expanded', item.open ? 'true' : 'false')
              .on('click', TimelineMessage.ToggledTool({ callId: item.key }))
              .children(
                h.span.class(iconMasks.chevron).attr('data-part', 'fold-chevron').attr('aria-hidden', 'true'),
                [`Worked for ${elapsed(item.ms)}`, ...(item.count === 0 ? [] : [`${item.count} ${item.count === 1 ? 'tool call' : 'tool calls'}`])].join(' · '),
                ...(item.failed === 0 ? [] : [h.span.class(styles.foldFailed).attr('data-part', 'fold-failed').children(`${item.failed} failed`)]),
              ),
          ]
        case 'Thought':
          return [
            h.div
              .key(item.key)
              .attr('data-part', 'thought')
              .children(
                h.button
                  .attr('type', 'button')
                  .class(styles.foldHead)
                  .attr('aria-expanded', item.open ? 'true' : 'false')
                  .on('click', TimelineMessage.ToggledTool({ callId: item.key }))
                  .children(h.span.class(iconMasks.chevron).attr('data-part', 'fold-chevron').attr('aria-hidden', 'true'), 'Thought'),
                ...(item.open ? [h.p.class(styles.thoughtBody).children(item.text)] : []),
              ),
          ]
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

    // One preview card for every image the rows name: each is one of its triggers.
    return PreviewCard(h, {
      key: 'image-preview',
      props: { open: model.preview.open, triggerId: model.preview.trigger, side: 'top', align: 'start', sideOffset: 6, collisionPadding: 8 },
      onEmit: {
        RequestedOpen: ({ triggerId }) => TimelineMessage.RequestedPreview({ trigger: triggerId }),
        RequestedClose: () => TimelineMessage.ClosedPreview(),
        Settled: () => undefined,
      },
      view: card => {
        const triggerOf: Trigger = triggerId => card.trigger({ element: h.a.attr('id', triggerId) })
        return h.div
          .attr('id', id('messages'))
          .class(styles.timeline)
          .attr('role', 'log')
          .attr('aria-label', 'Conversation')
          .children(
            ...(facts.earlier
              ? [
                  h.div
                    .key(`earlier:${facts.items[0]?.key ?? ''}`)
                    .class(classes(styles.earlier, phoneTargets))
                    .onMount(reachTop)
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
            ...facts.items.flatMap(item => itemView(item, triggerOf)),
            card.portal(h.div)?.children(
              card.positioner(h.div.class(styles.previewPositioner)).children(
                card
                  .popup(h.div.class(styles.previewPopup))
                  .attr('data-image-preview', model.preview.uri)
                  .children(...previewBody()),
              ),
            ),
          )
      },
    })
  },
})
