import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { copyText } from '@notrecode/web-plugin/clipboard'
import { classes } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { gripGlyph } from '@notrecode/web-plugin/grip'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { TextKit, wallSeconds } from '@notrecode/runtime-contracts/text'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Clock, Context, Effect, Option, Schema, Stream } from 'effect'
import {
  LandingHistoryRow,
  LandingLogResult,
  LandingQueueEntry,
  LandingStatus,
  landingFleetSetup,
  landingHistory,
  landingLog,
  landingQueue,
} from '../contracts.ts'

/**
 * The Fleet landing queue panel: the lead's `land-queue.txt` and its `ledger.tsv` as one screen, so the queue the shell
 * consumer drains is visible where the rest of the work lives. It replicates the landing queue screens a fleet owner
 * already knows (GitHub's merge queue, Buildkite's queue, the integration queue beside it): the rows read top to bottom
 * in the order the consumer works them — running lanes, then the line, then what the ledger settled — and every row keeps
 * one right-hand verdict. Nothing here decides or lands anything: the consumer owns that.
 */

export const LandingFleetMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(LandingQueueEntry), history: Schema.Array(LandingHistoryRow), now: Schema.Number },
  Setup: { queue: Schema.String, ledger: Schema.String },
  Failed: { message: Schema.String },
  Toggled: { bookmark: Schema.String },
  Refresh: {},
  Drafted: { field: Schema.Literals(['queue', 'ledger']), value: Schema.String },
  Save: {},
  Saved: {},
  SaveFailed: { message: Schema.String },
  CopySha: { sha: Schema.String },
  Copied: { sha: Schema.String, ok: Schema.Boolean },
  CopySetup: { text: Schema.String },
  SetupCopied: { text: Schema.String, ok: Schema.Boolean },
  Ticked: { now: Schema.Number },
  ToggledLog: { bookmark: Schema.String },
  LogLoaded: { bookmark: Schema.String, result: LandingLogResult },
  LogFailed: { bookmark: Schema.String, message: Schema.String },
})

/** The verdict column's pieces, as whole classes: YumCSS class strings can collide, so a state never overrides another. */
const verdictBase = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 0.25,
  flex: 'none',
  alignSelf: 'center',
  minHeight: '24px',
  fontSize: 'xs',
  fontWeight: 'medium',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
} as const

/** Every verdict keeps one label weight; only the colour says how the line ended, and only the sha is muted mono. */
const styles = {
  /** The panel is its own size container: rows follow the pane's width, not the window's. */
  page: css.class({ containerType: 'inline-size' }),
  verdict: css.class(verdictBase, { color: 'fg' }),
  verdictRunning: css.class(verdictBase, { color: 'accent-ink' }),
  verdictPushed: css.class(verdictBase, { color: 'success-ink' }),
  verdictRefused: css.class(verdictBase, { color: 'danger-ink' }),
  verdictHostFailed: css.class(verdictBase, { color: 'warning-ink' }),
  verdictSettled: css.class(verdictBase, { color: 'fg-muted' }),
  verdictPosition: css.class(verdictBase, { color: 'fg-muted', minWidth: '28px', justifyContent: 'flex-end' }),
  titleRow: css.class({ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5, columnGap: 0.5 }),
  refresh: css.class({
    flex: 'none',
    marginInlineStart: '2px',
    phone: { minHeight: '44px', minWidth: '44px' },
    touch: { minHeight: '44px', minWidth: '44px' },
    paneNarrow: { minHeight: '44px', minWidth: '44px', paddingInline: 0 },
  }),
  refreshFull: css.class({ paneNarrow: { display: 'none' } }),
  refreshCompact: css.class({ display: 'none', paneNarrow: { display: 'inline' } }),
  rowAlign: css.class({ justifyContent: 'center', minWidth: 0, boxSizing: 'border-box' }),
  /** One dense row for every state: a hairline above it, a hover tint, 40 px on a pointer and 44 on touch. */
  row: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0.25,
    minWidth: 0,
    minHeight: '40px',
    paddingBlock: 0.75,
    paddingInline: 1,
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    '&[data-fleet-open]': { backgroundColor: 'bg-muted' },
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
    touch: { minHeight: '44px' },
  }),
  body: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    width: '100%',
    maxWidth: '100%',
    minWidth: 0,
    alignSelf: 'stretch',
    boxSizing: 'border-box',
  }),
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    alignSelf: 'stretch',
    justifyContent: 'space-between',
    gap: 1,
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
  }),
  /** The row's text cell: `min-width: 0` lets the bookmark shrink and truncate instead of widening the card. */
  name: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, flex: '1 1 0', overflow: 'hidden' }),
  /** One line, never wrapped: the full name shows where it fits, the middle-clipped form in a narrow dock, `data-tip` always. */
  bookmark: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    flex: '0 1 auto',
    minWidth: 0,
    maxWidth: '100%',
    overflow: 'hidden',
    fontFamily: 'mono',
    fontSize: 'md',
    fontWeight: 'medium',
    color: 'fg',
  }),
  bookmarkFull: css.class({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    paneNarrow: { display: 'none' },
  }),
  /** One line in a narrow dock: the head shrinks (hard clip), the suffix with its ellipsis never does. */
  bookmarkShort: css.class({ display: 'none', minWidth: 0, maxWidth: '100%', whiteSpace: 'nowrap', paneNarrow: { display: 'inline-flex' } }),
  bookmarkHead: css.class({ minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' }),
  bookmarkOnly: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  bookmarkTail: css.class({ flex: 'none', whiteSpace: 'nowrap' }),
  facts: css.class({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: 1,
    rowGap: 0.25,
    minWidth: 0,
    maxWidth: '100%',
    boxSizing: 'border-box',
    paddingInlineStart: '24px',
  }),
  icon: css.class({ flex: 'none' }),
  iconNeutral: css.class({ color: 'fg-subtle' }),
  iconPushed: css.class({ color: 'success-ink' }),
  iconRefused: css.class({ color: 'danger-ink' }),
  iconWarning: css.class({ color: 'warning-ink' }),
  factDot: css.class({ flex: 'none', fontFamily: 'mono', fontSize: 'xs', color: 'fg-subtle' }),
  /** A fact: its own text never wraps, the facts line wraps between facts only. */
  meta: css.class({
    flex: 'none',
    fontFamily: 'mono',
    fontSize: 'xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
  lane: css.class({
    flex: 'none',
    fontFamily: 'mono',
    fontSize: 'xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
  factGroup: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, flex: 'none' }),
  factGroupNarrowHidden: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, flex: 'none', paneNarrow: { display: 'none' } }),
  shaWrap: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, flex: 'none', minWidth: 0 }),
  sha: css.class({ fontFamily: 'mono', fontSize: 'xs', fontWeight: 'normal', color: 'fg-muted', whiteSpace: 'nowrap' }),
  copy: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '20px',
    paddingInline: 0.25,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'accent-ink',
    font: 'inherit',
    fontFamily: 'mono',
    fontSize: 'xs',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    phone: { minHeight: '28px', minWidth: '44px' },
    touch: { minHeight: '28px', minWidth: '44px' },
  }),
  checkWrap: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    maxWidth: '100%',
    paddingInlineStart: '24px',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
  }),
  checkLine: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, width: '100%', minWidth: 0 }),
  check: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    flex: '1 1 0',
    minWidth: 0,
    boxSizing: 'border-box',
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'tight',
    textAlign: 'left',
    cursor: 'pointer',
    // A full-width disclosure line: 340 px of hit area over 28 px, so the reason sits right under the metadata
    // instead of inside a 44 px box's empty padding (council r2 and r3: the blank read as a spacing bug).
    phone: { minHeight: '28px' },
    touch: { minHeight: '28px' },
  }),
  logLink: css.class({
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: '24px',
    paddingInline: 0.25,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'accent-ink',
    font: 'inherit',
    fontFamily: 'mono',
    fontSize: 'xs',
    textDecorationLine: 'underline',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    phone: { minHeight: '28px', minWidth: '44px' },
    touch: { minHeight: '28px', minWidth: '44px' },
  }),
  caret: css.class({
    display: 'inline-flex',
    flex: 'none',
    width: '10px',
    height: '10px',
    backgroundColor: 'currentColor',
    maskImage:
      "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E\")",
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
    maskSize: 'contain',
    transitionProperty: 'transform',
    transitionDuration: 'fast',
  }),
  caretOpen: css.class({ transform: 'rotate(90deg)' }),
  /** The closed check: two lines, wrapped, so the reason stays readable in a narrow dock. */
  checkClip: css.class({
    minWidth: 0,
    display: '-webkit-box',
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    whiteSpace: 'normal',
    $raw: { WebkitLineClamp: '2', WebkitBoxOrient: 'vertical' },
  }),
  /** The opened check: the same line, wrapped, so the full failing test reads in place. */
  checkFull: css.class({ minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'normal' }),
  logWrap: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, width: '100%', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }),
  logPath: css.class({ margin: 0, fontFamily: 'mono', fontSize: 'xs', color: 'fg-subtle', overflowWrap: 'anywhere' }),
  logName: css.class({ margin: 0, fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted' }),
  log: css.class({
    margin: 0,
    width: '100%',
    minWidth: 0,
    maxWidth: '100%',
    boxSizing: 'border-box',
    maxHeight: '360px',
    overflow: 'auto',
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-code',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'tight',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    userSelect: 'text',
  }),
  group: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1,
    minHeight: '28px',
    paddingInline: 2,
    paddingBlock: 0.5,
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'xs',
    fontWeight: 'medium',
    phone: { paddingInline: 1.5 },
  }),
  groupCount: css.class({ fontVariantNumeric: 'tabular-nums' }),
  setup: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, maxWidth: '560px', minWidth: 0 }),
  setupActions: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  hint: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 0, maxWidth: '560px' }),
  commandRow: css.class({ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0 }),
  command: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    margin: 0,
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-code',
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: 'xs',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  }),
  copyTap: css.class({
    flex: 'none',
    minHeight: '28px',
    minWidth: '28px',
    phone: { minHeight: '44px', minWidth: '44px' },
    touch: { minHeight: '44px', minWidth: '44px' },
  }),
}

/** One row the panel draws, from the queue file or from the ledger's settled verdicts. */
interface FleetRow {
  readonly status: LandingStatus
  readonly bookmark: string
  readonly id: string | null
  readonly at: string | null
  /** Its place in the queue file (`1` first), or the index of a verdict read from the ledger. */
  readonly seq: number
  readonly lane: number | null
  readonly lander: string | null
  readonly gate: string | null
  readonly firstRed: string | null
  readonly sha: string | null
  readonly gateMillis: number | null
  readonly detail: string | null
}

/** The fields the failing-check line needs, whatever side of the queue the row came from. */
interface CheckedRow {
  readonly status: LandingStatus
  readonly detail: string | null
  readonly gate: string | null
  readonly firstRed: string | null
}

/** The one word the right-hand column says for a row. */
const verdictOf = (row: FleetRow): string => {
  switch (row.status) {
    case 'running':
      return 'Landing'
    case 'pushed':
      return 'Pushed'
    case 'refused':
      return 'Refused'
    case 'host-failed':
      return 'Host failed'
    case 'cancelled':
      return 'Cancelled'
    case 'held':
      return `Held #${String(row.seq)}`
    default:
      return `#${String(row.seq)}`
  }
}

const glyphOf = (status: LandingStatus): readonly [string, string] => {
  switch (status) {
    case 'running':
      return [panelIcons.bolt, styles.iconNeutral]
    case 'pushed':
      return [panelIcons.check, styles.iconPushed]
    case 'refused':
      return [panelIcons.xCircle, styles.iconRefused]
    case 'host-failed':
      return [panelIcons.box, styles.iconWarning]
    default:
      return [panelIcons.branch, styles.iconNeutral]
  }
}

/** One class per verdict, never two that set the same property: a YumCSS class string is not a cascade layer. */
const verdictClass = (status: LandingStatus): string => {
  switch (status) {
    case 'running':
      return styles.verdictRunning
    case 'pushed':
      return styles.verdictPushed
    case 'refused':
      return styles.verdictRefused
    case 'host-failed':
      return styles.verdictHostFailed
    case 'queued':
    case 'held':
      return styles.verdictPosition
    case 'cancelled':
      return styles.verdictSettled
    default:
      return styles.verdict
  }
}

const clipAssertion = (text: string): string => {
  const line = text.split(' > ').at(-1) ?? text

  return line.length > 140 ? `${line.slice(0, 139)}…` : line
}

interface FailingCheck {
  readonly short: string
  readonly full: string
}

/** The failing check a refused row keeps inline: the gate and the first failure in plain words, never a raw payload.
 * Opening the row swaps the assertion for the whole first red (its file and suite chain included), and the Log control
 * beside it opens the gate log on demand. The opened text wraps, so a phone never scrolls sideways. */
const failingCheck = (row: CheckedRow): FailingCheck => {
  if (row.status !== 'refused' && row.status !== 'host-failed') return { short: '', full: '' }
  const detail = row.detail?.trim() ?? ''
  if (row.status === 'host-failed') {
    const text = detail === '' ? 'The host failed the batch.' : detail

    return { short: text, full: text }
  }
  if (row.firstRed !== null) {
    const gate = row.gate ?? 'checks'

    return { short: `${gate} failed — ${clipAssertion(row.firstRed)}`, full: `${gate} failed — ${row.firstRed}` }
  }
  if (detail.startsWith('CONFLICTS')) {
    const conflicts = `Merge conflict — ${detail.slice('CONFLICTS'.length).trim()}`

    return { short: conflicts, full: conflicts }
  }
  if (detail === '')
    return { short: 'The lander refused the batch and the ledger carries no reason.', full: 'The lander refused the batch and the ledger carries no reason.' }
  if (detail.startsWith('NOT_PUSHED') || detail.includes('gate=') || detail.includes('first={')) {
    const gate = row.gate ?? 'checks'

    return { short: `${gate} failed`, full: `${gate} failed` }
  }

  return { short: detail, full: detail }
}

/** The ledger's `YYYY-MM-DD HH:MM:SS` as a millisecond stamp in the reader's own zone. */
const ledgerTime = (at: string | null): number | null => {
  if (at === null || at === '') return null
  const parsed = Date.parse(at.replace(' ', 'T'))

  return Number.isNaN(parsed) ? null : parsed
}

const relativeTime = (at: string | null, now: number): string | null => {
  const atMs = ledgerTime(at)
  if (atMs === null) return null
  const minutes = Math.floor(Math.max(0, now - atMs) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${String(minutes)}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${String(hours)}h ${String(minutes % 60).padStart(2, '0')}m ago`

  return TextKit.age({ now, at: atMs, style: 'detail' })
}

interface BookmarkParts {
  readonly head: string
  readonly tail: string
}

/** A long bookmark splits into a shrinking head and a fixed suffix so the distinguishing end stays visible. */
const bookmarkParts = (bookmark: string): BookmarkParts => {
  if (bookmark.length <= 12) return { head: bookmark, tail: '' }
  const tailLength = Math.min(9, Math.max(4, Math.floor(bookmark.length / 3)))

  return { head: bookmark.slice(0, bookmark.length - tailLength), tail: bookmark.slice(bookmark.length - tailLength) }
}

const shortSha = (sha: string): string => sha.slice(0, 7)

const jsonText = (value: string): string => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')

/** The exact `notre config set` line for these two paths, safe to paste in a shell. */
const fleetCommand = (queue: string, ledger: string): string =>
  `notre config set integration-queue.fleet '${`{"queue":"${jsonText(queue)}","ledger":"${jsonText(ledger)}"}`.replaceAll("'", "'\\''")}'`

/** A gate log written as the JSON task record reads as its detail lines instead of escaped `\\n`. */
const LogRecord = Schema.Struct({ detail: Schema.String })
const decodeLogRecord = Schema.decodeUnknownOption(Schema.fromJsonString(LogRecord))
const prettyLog = (text: string): string => {
  const decoded = decodeLogRecord(text.trim())

  return Option.isSome(decoded) ? decoded.value.detail.trimEnd() : text.trimEnd()
}

const gateMillisOf = (detail: string | null): number | null => {
  if (detail === null) return null
  const match = /gate (?:(\d+)m)?(\d+)s\b/u.exec(detail)
  if (match?.[2] === undefined) return null
  const minutes = match[1] === undefined ? 0 : Number.parseInt(match[1], 10)

  return (minutes * 60 + Number.parseInt(match[2], 10)) * 1_000
}

const logPanel = (
  h: Html.H<typeof LandingFleetMessage.Type>,
  input: { readonly bookmark: string; readonly log: LandingLogResult | undefined; readonly error: string },
) => {
  if (input.error !== '') return h.p.class(panelClasses.error).attr('data-fleet-log-error', input.bookmark).children(input.error)
  if (input.log === undefined) return h.p.class(panelClasses.note).attr('data-fleet-log-loading', input.bookmark).children('Reading the log…')
  const log = input.log
  const file = log.files[0]
  const body = file === undefined ? '' : log.truncated ? `…\n${prettyLog(file.text)}` : prettyLog(file.text)

  return h.div
    .class(styles.logWrap)
    .attr('data-fleet-log-panel', input.bookmark)
    .children(
      file === undefined
        ? [
            log.note.trim() !== '' && h.pre.class(styles.log).attr('data-fleet-log-note', input.bookmark).children(log.note.trimEnd()),
            log.gateDir === null && log.note.trim() === '' && h.p.class(panelClasses.note).children('No log for this refusal.'),
          ]
        : [
            log.gateDir !== null &&
              h.p
                .class(styles.logPath)
                .attr('data-fleet-log-path', input.bookmark)
                .attr('data-tip', log.gateDir)
                .children(log.gateDir.split('/').at(-1) ?? log.gateDir),
            h.p.class(styles.logName).attr('data-fleet-log-file', file.name).children(file.name),
            h.pre.class(styles.log).children(body),
          ],
    )
}

const rowView = (h: Html.H<typeof LandingFleetMessage.Type>, input: { readonly row: FleetRow; readonly model: Model; readonly now: number }) => {
  const { row, model, now } = input
  const expanded = model.expanded.includes(row.bookmark)
  const logOpen = model.openLogs.includes(row.bookmark)
  const check = failingCheck(row)
  const verdict = verdictOf(row)
  const [glyph, tone] = glyphOf(row.status)
  const atMs = ledgerTime(row.at)
  const relative = relativeTime(row.at, now)
  const elapsed = row.status === 'running' && atMs !== null ? TextKit.elapsed({ since: atMs, now }) : null
  const laneText =
    row.status === 'running'
      ? [row.lane === null ? '' : `lane ${String(row.lane)}`, row.lander ?? '', elapsed ?? ''].filter(part => part !== '').join(' · ')
      : (row.status === 'refused' || row.status === 'host-failed' || row.status === 'pushed') && (row.lane !== null || row.lander !== null)
        ? [row.lane === null ? '' : `lane ${String(row.lane)}`, row.lander ?? ''].filter(part => part !== '').join(' · ')
        : ''
  const gateText = row.status === 'pushed' && row.gateMillis !== null ? TextKit.duration({ millis: row.gateMillis }) : null
  const sha = row.status === 'pushed' ? row.sha : null
  const copied = sha !== null && model.copied === sha
  const bookmark = bookmarkParts(row.bookmark)
  const meta = row.status === 'running' ? null : relative
  const metaInFacts = row.status === 'pushed' || row.status === 'refused' || row.status === 'host-failed'
  const showCheck = check.short !== ''
  const dot = h.span.class(styles.factDot).attr('aria-hidden', 'true').children('·')
  const metaEl =
    meta === null
      ? null
      : h.span
          .class(styles.meta)
          .attr('data-fleet-meta', '')
          .attr('data-tip', row.at ?? '')
          .children(meta)
  const laneEl = h.span
    .class(styles.lane)
    .attr('data-fleet-lane', '')
    .attr('data-fleet-elapsed', elapsed ?? '')
    .children(laneText)
  const gateEl = h.span
    .class(styles.meta)
    .attr('data-fleet-gate', '')
    .attr('data-tip', 'gate time')
    .children(gateText ?? '')
  const shaEl =
    sha === null
      ? null
      : h.span
          .class(styles.shaWrap)
          .attr('data-fleet-sha', sha)
          .children(
            h.span.class(styles.sha).attr('data-tip', sha).children(shortSha(sha)),
            h.button
              .attr('type', 'button')
              .attr('data-fleet-copy', sha)
              .attr('aria-label', `Copy commit ${sha}`)
              .attr('data-tip', `Copy ${sha}`)
              .class(styles.copy)
              .on('click', () => LandingFleetMessage.CopySha({ sha }))
              .children(copied ? 'Copied' : 'Copy'),
          )
  const hasAfterMeta = laneText !== '' || gateText !== null || sha !== null
  const showFacts = (metaInFacts && metaEl !== null) || hasAfterMeta

  return h.li
    .class(styles.row, styles.rowAlign)
    .attr('data-fleet-row', row.bookmark)
    .attr('data-fleet-state', row.status)
    .attr('data-fleet-open', expanded || logOpen ? '' : undefined)
    .attr('data-fleet-id', row.id ?? '')
    .children(
      h.div
        .class(styles.body)
        .attr('data-fleet-body', '')
        .children(
          h.div
            .class(styles.head)
            .attr('data-fleet-head', '')
            .children(
              h.div.class(styles.name).children(
                h.span.class(styles.icon, tone, glyph).attr('data-fleet-glyph', '').attr('aria-hidden', 'true'),
                h.span
                  .class(styles.bookmark)
                  .attr('data-tip', row.bookmark)
                  .children(
                    h.span.class(styles.bookmarkFull).attr('data-fleet-bookmark-full', '').children(row.bookmark),
                    h.span
                      .class(styles.bookmarkShort)
                      .attr('data-fleet-bookmark-short', '')
                      .attr('aria-hidden', 'true')
                      .children(
                        h.span
                          .class(bookmark.tail === '' ? styles.bookmarkOnly : styles.bookmarkHead)
                          .attr('data-fleet-bookmark-head', '')
                          .children(bookmark.head),
                        bookmark.tail !== '' && h.span.class(styles.bookmarkTail).attr('data-fleet-bookmark-tail', '').children('…', bookmark.tail),
                      ),
                  ),
              ),
              !metaInFacts && metaEl,
              h.span
                .class(verdictClass(row.status))
                .attr('data-fleet-verdict', '')
                .children(verdict, showCheck && h.span.class(styles.caret, expanded || logOpen ? styles.caretOpen : false).attr('aria-hidden', 'true')),
            ),
          showFacts &&
            h.div
              .class(styles.facts)
              .attr('data-fleet-facts', '')
              .children(
                metaInFacts && metaEl,
                laneText !== '' &&
                  h.span
                    .class(row.status === 'running' ? styles.factGroup : styles.factGroupNarrowHidden)
                    .children(metaInFacts && metaEl !== null && dot, laneEl),
                gateText !== null && h.span.class(styles.factGroup).children(((metaInFacts && metaEl !== null) || laneText !== '') && dot, gateEl),
                shaEl !== null &&
                  h.span.class(styles.factGroup).children(((metaInFacts && metaEl !== null) || laneText !== '' || gateText !== null) && dot, shaEl),
              ),
          showCheck &&
            h.div.class(styles.checkWrap).children(
              h.div.class(styles.checkLine).children(
                !logOpen &&
                  h.button
                    .attr('type', 'button')
                    .attr('data-fleet-check', row.bookmark)
                    .attr('aria-expanded', expanded ? 'true' : 'false')
                    .attr('data-tip', check.full)
                    .class(styles.check)
                    .on('click', () => LandingFleetMessage.Toggled({ bookmark: row.bookmark }))
                    .children(h.span.class(expanded ? styles.checkFull : styles.checkClip).children(expanded ? check.full : check.short)),
                h.button
                  .attr('type', 'button')
                  .attr('data-fleet-log', row.bookmark)
                  .attr('aria-expanded', logOpen ? 'true' : 'false')
                  .class(styles.logLink)
                  .on('click', () => LandingFleetMessage.ToggledLog({ bookmark: row.bookmark }))
                  .children(logOpen ? 'Hide log' : 'Log'),
              ),
              logOpen && logPanel(h, { bookmark: row.bookmark, log: model.logs[row.bookmark], error: model.logErrors[row.bookmark] ?? '' }),
            ),
        ),
    )
}

/** What a row carries whatever side of the queue it came from: the two reads are flattened to one shape before drawing. */
const queueRow = (entry: LandingQueueEntry): FleetRow => ({
  status: entry.status,
  bookmark: entry.bookmark,
  id: entry.id,
  at: entry.since,
  seq: entry.position,
  lane: entry.lane,
  lander: entry.lander,
  gate: entry.gate,
  firstRed: entry.firstRed,
  sha: entry.sha,
  gateMillis: gateMillisOf(entry.detail),
  detail: entry.detail,
})

const historyRow = (row: LandingHistoryRow, index: number): FleetRow => ({
  status: row.verdict,
  bookmark: row.bookmark,
  id: null,
  at: row.at,
  seq: index,
  lane: row.lane,
  lander: row.lander,
  gate: row.gate,
  firstRed: row.firstRed,
  sha: row.sha,
  gateMillis: row.gateSeconds === null ? null : row.gateSeconds * 1_000,
  detail: row.detail,
})

/** Newest first, by the ledger's own `YYYY-MM-DD HH:MM:SS`, which sorts as text. */
const byTimeDesc = (left: FleetRow, right: FleetRow): number => (right.at ?? '').localeCompare(left.at ?? '')

const groupRow = (h: Html.H<typeof LandingFleetMessage.Type>, id: string, title: string, count: number) =>
  h.li
    .class(styles.group)
    .attr('data-fleet-group', id)
    .children(h.span.children(title), h.span.class(styles.groupCount).children(String(count)))

const Model = Schema.Struct({
  entries: Schema.NullOr(Schema.Array(LandingQueueEntry)),
  history: Schema.NullOr(Schema.Array(LandingHistoryRow)),
  error: Schema.String,
  setup: Schema.NullOr(Schema.Struct({ queue: Schema.String, ledger: Schema.String })),
  setupError: Schema.String,
  saving: Schema.Boolean,
  expanded: Schema.Array(Schema.String),
  now: Schema.Number,
  copied: Schema.String,
  copiedCommand: Schema.String,
  queue: Schema.String,
  ledger: Schema.String,
  openLogs: Schema.Array(Schema.String),
  logs: Schema.Record(Schema.String, LandingLogResult),
  logErrors: Schema.Record(Schema.String, Schema.String),
})
type Model = typeof Model.Type

const UnconfiguredError = Schema.Struct({ _tag: Schema.String, message: Schema.String })

const isUnconfigured = (error: unknown) => {
  const decoded = Schema.decodeUnknownOption(UnconfiguredError)(error)
  return Option.isSome(decoded) && decoded.value._tag === 'LandingQueueUnavailable' && decoded.value.message === 'the fleet landing queue is not configured'
}

/** `landing.queue` plus `landing.history`: what runs and waits, and what the ledger settled. */
const read = Effect.fn('fleet queue read')(function* (client: Context.Service.Shape<typeof KernelClient>) {
  const queue = yield* Effect.result(client.invoke(landingQueue, {}))

  if (queue._tag === 'Failure') {
    if (!isUnconfigured(queue.failure)) {
      return LandingFleetMessage.Failed({ message: `The fleet queue could not be read (${describeError(queue.failure)}).` })
    }
    const setup = yield* Effect.result(client.invoke(landingFleetSetup, {}))

    return setup._tag === 'Success'
      ? LandingFleetMessage.Setup({ queue: setup.success.queue, ledger: setup.success.ledger })
      : LandingFleetMessage.Setup({ queue: '', ledger: '' })
  }
  const history = yield* Effect.result(client.invoke(landingHistory, { limit: 8 }))

  if (history._tag === 'Failure') {
    return LandingFleetMessage.Failed({ message: `The fleet queue could not be read (${describeError(history.failure)}).` })
  }

  const now = yield* Clock.currentTimeMillis

  return LandingFleetMessage.Loaded({ entries: [...queue.success], history: [...history.success.rows], now })
})

export class LoadLandingFleet extends Command.Service<LoadLandingFleet>()('landing-fleet/Load', {
  args: {},
  success: LandingFleetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(Effect.map(KernelClient, client => () => read(client)))
}

export class SaveFleetSetup extends Command.Service<SaveFleetSetup>()('landing-fleet/Save', {
  args: { queue: Schema.String, ledger: Schema.String },
  success: LandingFleetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ queue, ledger }) =>
        client
          .invokeById('config.set', {
            key: 'integration-queue.fleet',
            value: { queue: queue.trim(), ledger: ledger.trim() },
          })
          .pipe(
            Effect.match({
              onSuccess: () => LandingFleetMessage.Saved(),
              onFailure: error => LandingFleetMessage.SaveFailed({ message: describeError(error) }),
            }),
          )
    }),
  )
}

export class CopyFleetSha extends Command.Service<CopyFleetSha>()('landing-fleet/CopySha', {
  args: { sha: Schema.String },
  success: LandingFleetMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ sha }: { readonly sha: string }) => Effect.map(copyText(sha), ok => LandingFleetMessage.Copied({ sha, ok }))),
  )
}

export class CopyFleetCommand extends Command.Service<CopyFleetCommand>()('landing-fleet/CopyCommand', {
  args: { text: Schema.String },
  success: LandingFleetMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }: { readonly text: string }) => Effect.map(copyText(text), ok => LandingFleetMessage.SetupCopied({ text, ok }))),
  )
}

export class LoadFleetLog extends Command.Service<LoadFleetLog>()('landing-fleet/Log', {
  args: { bookmark: Schema.String, gate: Schema.String },
  success: LandingFleetMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ bookmark, gate }: { readonly bookmark: string; readonly gate: string }) =>
        client.invoke(landingLog, gate === '' ? { bookmark } : { bookmark, gate }).pipe(
          Effect.match({
            onSuccess: result => LandingFleetMessage.LogLoaded({ bookmark, result }),
            onFailure: error => LandingFleetMessage.LogFailed({ bookmark, message: describeError(error) }),
          }),
        )
    }),
  )
}

const Def = Html.component({ name: 'FleetLandingQueue', model: Model, message: LandingFleetMessage, events: IslandEvents })

export const LandingFleetNoDeps = Def.make({
  init: $ =>
    $.set({
      entries: null,
      history: null,
      error: '',
      setup: null,
      setupError: '',
      saving: false,
      expanded: [],
      now: 0,
      copied: '',
      copiedCommand: '',
      queue: '',
      ledger: '',
      openLogs: [],
      logs: {},
      logErrors: {},
    }).run(LoadLandingFleet.make()),
  subscriptions: $ => {
    const running = ($.model.entries ?? []).some(row => row.status === 'running')

    return running ? [Subscription.make('tick', wallSeconds.pipe(Stream.map(now => LandingFleetMessage.Ticked({ now }))))] : []
  },
  update: {
    Loaded: ($, { entries, history, now }) =>
      $.evolve({
        entries,
        history,
        now,
        error: '',
        setup: null,
        setupError: '',
        saving: false,
        copied: '',
        copiedCommand: '',
        openLogs: [],
        logs: {},
        logErrors: {},
      }),
    Setup: ($, { queue, ledger }) =>
      $.evolve({
        entries: null,
        history: null,
        error: '',
        setup: { queue, ledger },
        setupError: '',
        saving: false,
        copied: '',
        copiedCommand: '',
        queue,
        ledger,
        openLogs: [],
        logs: {},
        logErrors: {},
      }),
    Failed: ($, { message }) => $.evolve({ error: message, setup: null, saving: false, copied: '', copiedCommand: '' }),
    Drafted: ($, { field, value }) =>
      $.model.setup === null
        ? $
        : $.evolve({
            setup: { ...$.model.setup, [field]: value },
            ...(field === 'queue' ? { queue: value } : { ledger: value }),
            setupError: '',
            copiedCommand: '',
          }),
    Save: $ =>
      $.model.setup === null
        ? $
        : $.evolve({ saving: true, setupError: '' }).run(SaveFleetSetup.make({ queue: $.model.setup.queue, ledger: $.model.setup.ledger })),
    Saved: $ => $.evolve({ saving: false, setup: null, setupError: '' }).run(LoadLandingFleet.make()),
    SaveFailed: ($, { message }) => $.evolve({ saving: false, setupError: message }),
    CopySha: ($, { sha }) => $.evolve({ copied: '' }).run(CopyFleetSha.make({ sha })),
    Copied: ($, { sha, ok }) => $.evolve({ copied: ok ? sha : '' }),
    CopySetup: ($, { text }) => $.evolve({ copiedCommand: '' }).run(CopyFleetCommand.make({ text })),
    SetupCopied: ($, { text, ok }) => $.evolve({ copiedCommand: ok ? text : '' }),
    Ticked: ($, { now }) => $.evolve({ now }),
    Toggled: ($, { bookmark }) =>
      $.evolve({
        expanded: $.model.expanded.includes(bookmark) ? $.model.expanded.filter(open => open !== bookmark) : [...$.model.expanded, bookmark],
      }),
    ToggledLog: ($, { bookmark }) => {
      const open = $.model.openLogs.includes(bookmark)
      const next = $.evolve({ openLogs: open ? $.model.openLogs.filter(each => each !== bookmark) : [...$.model.openLogs, bookmark] })
      if (open || bookmark in $.model.logs || ($.model.logErrors[bookmark] ?? '') !== '') return next
      const row = [...($.model.entries ?? []).map(queueRow), ...($.model.history ?? []).map(historyRow)].find(candidate => candidate.bookmark === bookmark)

      return next.run(LoadFleetLog.make({ bookmark, gate: row?.gate ?? '' }))
    },
    LogLoaded: ($, { bookmark, result }) => $.evolve({ logs: { ...$.model.logs, [bookmark]: result }, logErrors: { ...$.model.logErrors, [bookmark]: '' } }),
    LogFailed: ($, { bookmark, message }) => $.evolve({ logErrors: { ...$.model.logErrors, [bookmark]: message } }),
    Refresh: $ => $.evolve({ error: '', setupError: '', copied: '' }).run(LoadLandingFleet.make()),
  },
  view: (h, model) => {
    const entries = model.entries
    const history = model.history
    const now = model.now === 0 ? WallClock.currentTimeMillis() : model.now
    const rows: ReadonlyArray<FleetRow> = (entries ?? []).map(queueRow)
    const running = rows.filter(row => row.status === 'running').toSorted((left, right) => (left.lane ?? 0) - (right.lane ?? 0) || left.seq - right.seq)
    const queued = rows.filter(row => row.status === 'queued')
    // A line the file still holds but the ledger already settled (a refusal the consumer has not popped) belongs with the
    // verdicts, never above "Queued #2"; a settled bookmark the file still holds is not listed twice.
    const inQueue = new Set(rows.map(row => row.bookmark))
    const settled = rows.filter(row => row.status !== 'running' && row.status !== 'queued')
    const recent = [...settled, ...(history ?? []).filter(row => !inQueue.has(row.bookmark)).map(historyRow)].toSorted(byTimeDesc).slice(0, 8)
    const live = running.length + queued.length
    const setup = model.setup
    const setupReady = setup !== null && setup.queue.trim() !== '' && setup.ledger.trim() !== '' && !model.saving
    const command = fleetCommand(
      model.queue.trim() === '' ? '/path/to/land-queue.txt' : model.queue.trim(),
      model.ledger.trim() === '' ? '/path/to/ledger.tsv' : model.ledger.trim(),
    )
    const commandBlock = (marker: string) =>
      h.div
        .class(styles.commandRow)
        .attr(marker, '')
        .children(
          h.code.class(styles.command).attr('data-fleet-command-text', '').children(command),
          Button(h, { props: { type: 'button' }, onPress: LandingFleetMessage.CopySetup({ text: command }) })
            .attr('aria-label', 'Copy command')
            .attr('data-fleet-copy-command', '')
            .attr('data-tip', model.copiedCommand === command ? 'Copied' : 'Copy')
            .class(classes(buttonClasses.ghostSm, styles.copyTap))
            .children(h.span.attr('aria-hidden', 'true').class(model.copiedCommand === command ? iconMasks.check : iconMasks.copy)),
        )
    const setupForm =
      setup === null
        ? []
        : h.div
            .attr('data-fleet-setup', '')
            .class(styles.setup)
            .children(
              h.label.class(panelClasses.field).children(
                'Queue file',
                h.input
                  .class(panelClasses.input)
                  .attr('type', 'text')
                  .attr('data-fleet-queue-input', '')
                  .attr('aria-label', 'Queue file')
                  .attr('autocomplete', 'off')
                  .attr('spellcheck', 'false')
                  .value(setup.queue)
                  .on('input', ({ value }) => LandingFleetMessage.Drafted({ field: 'queue', value })),
              ),
              h.label.class(panelClasses.field).children(
                'Ledger file',
                h.input
                  .class(panelClasses.input)
                  .attr('type', 'text')
                  .attr('data-fleet-ledger-input', '')
                  .attr('aria-label', 'Ledger file')
                  .attr('autocomplete', 'off')
                  .attr('spellcheck', 'false')
                  .value(setup.ledger)
                  .on('input', ({ value }) => LandingFleetMessage.Drafted({ field: 'ledger', value })),
              ),
              model.setupError === '' ? [] : h.p.attr('role', 'alert').attr('data-fleet-setup-error', '').class(panelClasses.error).children(model.setupError),
              commandBlock('data-fleet-setup-command'),
              h.div.class(styles.setupActions).children(
                h.button
                  .attr('type', 'button')
                  .attr('data-fleet-save', '')
                  .attr('disabled', setupReady ? undefined : '')
                  .attr('aria-busy', model.saving ? 'true' : 'false')
                  .class(buttonClasses.primarySm)
                  .on('click', LandingFleetMessage.Save())
                  .children('Save'),
              ),
            )
    return h.section
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane, styles.page)
      .children(
        h.header
          .attr('data-panel-header', '')
          .class(panelClasses.header)
          .children(
            h.span.class(panelClasses.grip).attr('data-grip', 'tab').attr('aria-hidden', 'true').children(h.span.class(gripGlyph).attr('data-grip-glyph', '')),
            h.div.class(panelClasses.heading).children(
              h.div.class(panelClasses.titleRow, styles.titleRow).children(
                h.h1.attr('data-panel-title', '').class(panelClasses.title).children('Fleet queue'),
                entries !== null &&
                  h.span
                    .attr('data-panel-count', String(live))
                    .attr('data-tip', 'Landing now and queued')
                    .attr('aria-label', `${String(live)} in the queue`)
                    .class(panelClasses.count)
                    .children(String(live)),
                h.button
                  .attr('type', 'button')
                  .attr('data-fleet-refresh', '')
                  .attr('aria-label', 'Refresh')
                  .attr('data-tip', 'Refresh')
                  .class(buttonClasses.secondarySm, styles.refresh)
                  .on('click', LandingFleetMessage.Refresh())
                  .children(
                    h.span.class(styles.refreshFull).children('Refresh'),
                    h.span.class(styles.refreshCompact).attr('aria-hidden', 'true').children('↻'),
                  ),
              ),
            ),
          ),
        setup !== null
          ? setupForm
          : model.error === ''
            ? entries === null || history === null
              ? PanelParts.loading(h, { label: 'Reading the fleet queue', marker: 'data-fleet-loading' })
              : entries.length === 0 && history.length === 0
                ? PanelParts.empty(h, {
                    icon: panelIcons.branch,
                    marker: 'data-fleet-empty',
                    title: 'The queue is empty',
                    text: 'Nothing is queued to land yet.',
                  })
                : h.ul
                    .class(panelClasses.list)
                    .children(
                      ...(running.length === 0
                        ? []
                        : [groupRow(h, 'running', 'Landing now', running.length), ...running.map(row => rowView(h, { row, model, now }))]),
                      ...(queued.length === 0
                        ? []
                        : [
                            groupRow(h, 'queued', 'Queued', queued.length),
                            ...queued.map((row, index) => rowView(h, { row: { ...row, seq: index + 1 }, model, now })),
                          ]),
                      ...(recent.length === 0 ? [] : [groupRow(h, 'recent', 'Recent', recent.length), ...recent.map(row => rowView(h, { row, model, now }))]),
                    )
            : h.div.attr('data-fleet-error', '').children(
                PanelParts.error(h, {
                  message: model.error,
                  recovery: 'Point this installation at the fleet’s queue files in Settings, then refresh.',
                  action: { label: 'Refresh', onPress: LandingFleetMessage.Refresh() },
                }),
                h.div.class(styles.hint).attr('data-fleet-hint', '').children(commandBlock('data-fleet-hint-command')),
              ),
      )
  },
})

export const LandingFleet = LandingFleetNoDeps.pipe(
  Component.provide([LoadLandingFleet.layer, SaveFleetSetup.layer, CopyFleetSha.layer, CopyFleetCommand.layer, LoadFleetLog.layer], { local: true }),
)
