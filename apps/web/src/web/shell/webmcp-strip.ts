import { Command, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema } from 'effect'
import { copyText } from '@maocode/web-plugin/clipboard'
import { srOnly } from '../design/common.ts'
import { css } from '../design/css.ts'
import { ShellChrome } from './chrome.ts'

/**
 * The WebMCP pairing strip: a tab's binding, drawn above the layout and never as an overlay, so it cannot cover the
 * controls it protects. Its Message, Model and view live here (`webmcp-strip.ts`), a child of the shell root.
 *
 * A phone has one row (`QA 2026-11-30` row 7): the state in five words, a control that copies the pairing id and Hide.
 * Hide folds the strip into a chip and leaves the pairing alone, since a driver that needs one call should not keep a
 * header block on screen to keep it; Revoke moved behind that chip, one press further from a mis-tap.
 */

const Pairing = Schema.Struct({ id: Schema.String, origin: Schema.String, participant: Schema.String })

const WebMcpStripProps = Schema.Struct({
  /** The tab asked for a pairing, or holds one: the strip stays until it ends. */
  requested: Schema.Boolean,
  /** Why the pairing failed, as the page shows it. */
  error: Schema.String,
  pairing: Schema.NullOr(Pairing),
  /** A phone draws the compact row; a wide screen keeps the full line and its Revoke. */
  phone: Schema.Boolean,
  /** The person folded the strip into a chip: the pairing continues, the row is out of the way. */
  hidden: Schema.Boolean,
  /** The chip's menu, which is where Revoke lives once the strip is hidden. */
  menuOpen: Schema.Boolean,
})
export type WebMcpStripProps = typeof WebMcpStripProps.Type

const WebMcpStripModel = Schema.Struct({
  copied: Schema.Boolean,
  /** A copy the browser refused: the row prints the id instead of keeping a control that cannot work. */
  revealId: Schema.Boolean,
})
type WebMcpStripModel = typeof WebMcpStripModel.Type

export const WebMcpStripMessage = UiSchema.TaggedEnum({
  HidePressed: {},
  ChipPressed: {},
  ShowPressed: {},
  CopyPressed: {},
  Copied: { copied: Schema.Boolean },
  EndPressed: {},
})
export type WebMcpStripMessage = typeof WebMcpStripMessage.Type

export const WebMcpStripEvents = UiSchema.TaggedEnum({
  /** The person ended the pairing, or dismissed the failure it reported. */
  Ended: { error: Schema.String },
  /** The person folded the strip into a chip: the pairing continues, the row is out of the way. */
  Hid: {},
  /** The person asked for the full row again, from the chip's menu. */
  Shown: {},
  /** The person opened or closed the chip's menu. */
  MenuToggled: {},
})
export type WebMcpStripEvents = typeof WebMcpStripEvents.Type

/** Copying the exact id the strip holds: it writes the pairing it shows, and a refusal reveals the id instead. */
const CopyId = Command.make('WebMcpStrip/CopyPairingId', { args: { id: Schema.String } }, ({ id }) =>
  copyText(id).pipe(Effect.map(copied => WebMcpStripMessage.Copied({ copied }))),
)

const strip = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.5,
  paddingInline: 1.5,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  backgroundColor: 'bg-raised',
  color: 'fg-muted',
  fontSize: 'xs',
} as const

const styles = {
  /** A wide screen: the full line, wrapping when the participant and origin do not fit. */
  wide: css.class(strip, { flexWrap: 'wrap', paddingBlock: 0.5 }),
  /** A phone: one row, its label truncated, every control a 44 px target where the pointer is a finger. */
  row: css.class(strip, {
    boxSizing: 'border-box',
    minHeight: '44px',
    paddingBlock: 0,
    '& :is(button, a, [role="button"])': { minWidth: '44px', minHeight: '44px' },
  }),
  stack: css.class({ display: 'flex', flexDirection: 'column' }),
  label: css.class({ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  id: css.class({ fontFamily: 'mono', overflowWrap: 'anywhere' }),
  menu: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    paddingInline: 1.5,
    paddingBlock: 0.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-raised',
    fontSize: 'xs',
  }),
}

/** What the strip says: five words on a phone, who and until when on a wide screen. */
const labelOf = (props: WebMcpStripProps) =>
  props.pairing === null
    ? props.error === ''
      ? 'Pairing this tab…'
      : props.error
    : props.phone
      ? 'WebMCP paired · expires in 5 min'
      : `WebMCP paired for ${props.pairing.participant} · ${props.pairing.origin} · expires after 5 minutes`

const WebMcpStripDef = Html.component({
  name: 'WebMcpStrip',
  props: WebMcpStripProps,
  model: WebMcpStripModel,
  message: WebMcpStripMessage,
  events: WebMcpStripEvents,
})

export const WebMcpStrip = WebMcpStripDef.make({
  init: () => ({ copied: false, revealId: false }),
  update: {
    HidePressed: $ => $.emit(WebMcpStripEvents.Hid()),
    ChipPressed: $ => $.emit(WebMcpStripEvents.MenuToggled()),
    ShowPressed: $ => $.emit(WebMcpStripEvents.Shown()),
    CopyPressed: $ => ($.props.pairing === null ? $ : $.run(CopyId.make({ id: $.props.pairing.id }))),
    Copied: ($, { copied }) => (copied ? $.evolve({ copied: true }) : $.evolve({ copied: false, revealId: true })),
    EndPressed: $ => $.emit(WebMcpStripEvents.Ended({ error: '' })),
  },
  view: (h, model) => {
    const props = h.props
    const pairing = props.pairing
    const text = labelOf(props)
    if (!props.phone)
      return h.div
        .class(styles.wide)
        .attr('data-webmcp-pairing', '')
        .attr('aria-live', 'polite')
        .children(
          h.span.children(text),
          pairing === null ? null : h.code.attr('id', 'webmcp-pairing-id').class(styles.id).children(pairing.id),
          ShellChrome.button(h, {
            label: props.requested ? 'Revoke WebMCP' : 'Dismiss',
            variant: 'secondary',
            onClick: WebMcpStripMessage.EndPressed(),
          }),
        )
    if (pairing === null)
      return h.div
        .class(styles.row)
        .attr('data-webmcp-pairing', '')
        .attr('aria-live', 'polite')
        .children(
          h.span.class(styles.label).children(text),
          ShellChrome.button(h, { label: 'Dismiss', variant: 'secondary', onClick: WebMcpStripMessage.EndPressed() }),
        )
    // Hidden: the chip keeps saying the tab is paired, and its menu is where Revoke went.
    if (props.hidden)
      return h.div
        .class(styles.stack)
        .attr('data-webmcp-pairing', '')
        .attr('data-webmcp-hidden', 'true')
        .attr('aria-live', 'polite')
        .children(
          h.div.class(styles.row).children(
            ShellChrome.button(h, {
              label: 'WebMCP paired',
              variant: 'secondary',
              onClick: WebMcpStripMessage.ChipPressed(),
            })
              .attr('data-webmcp-chip', '')
              .attr('aria-expanded', String(props.menuOpen))
              .attr('title', 'The strip is hidden; this tab stays paired for 5 minutes.'),
          ),
          props.menuOpen
            ? h.div
                .class(styles.menu)
                .attr('data-webmcp-chip-menu', '')
                .children(
                  ShellChrome.button(h, { label: 'Revoke WebMCP', variant: 'secondary', onClick: WebMcpStripMessage.EndPressed() }),
                  ShellChrome.button(h, { label: 'Show the pairing', variant: 'ghost', onClick: WebMcpStripMessage.ShowPressed() }),
                )
            : null,
        )
    return h.div
      .class(styles.row)
      .attr('data-webmcp-pairing', '')
      .attr('data-webmcp-copied', model.copied ? 'true' : undefined)
      .attr('aria-live', 'polite')
      .children(
        h.span.class(styles.label).children(model.revealId ? 'Copy the pairing id below' : text),
        h.code
          .attr('id', 'webmcp-pairing-id')
          .class(model.revealId ? styles.id : srOnly)
          .children(pairing.id),
        ShellChrome.button(h, {
          label: model.copied ? 'Pairing id copied' : 'Copy pairing id',
          variant: 'secondary',
          onClick: WebMcpStripMessage.CopyPressed(),
        }),
        ShellChrome.button(h, {
          label: 'Hide',
          variant: 'secondary',
          onClick: WebMcpStripMessage.HidePressed(),
        }).attr('title', 'Hide the strip: this tab stays paired.'),
      )
  },
})
