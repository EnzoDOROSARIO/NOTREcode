import { Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { classes } from '@notrecode/web-plugin/design'
import { headerChip } from '@notrecode/web-plugin/header-chip'
import { iconMasks, isMask } from '@notrecode/web-plugin/icons'
import { codeSplit, codeSplitTrail } from '@notrecode/web-plugin/markdown-blocks'
import { Menu } from '@notrecode/web-plugin/menu'
import { Effect, Schema, Stream } from 'effect'

/**
 * The trailing half of a fenced block's split (owner ask ^ekhmzxqr): the chevron beside Copy that opens the actions the
 * block's language takes — Run in terminal, Open in <app> — so a phone's bar keeps every press inside its frame instead of
 * pushing Copy out of it. Copy leads, as the owner's council put it, and this draws nothing at all for a block no plugin
 * claims (`codeMenu` answers nothing there).
 *
 * The kit's `Menu` owns the keyboard and the dismissal: Enter or Space on the chevron opens it on the first row, the
 * arrows, Home and End move, Escape closes and hands the focus back to the chevron, and a press outside closes it. This
 * owns whether it is open, and answers `Ran` with the action's id: the timeline runs the page command that id names. It
 * answers `Approached` when the pointer enters the chevron, it takes the focus, or a touch starts on it: the timeline
 * calls the operations the block's buttons prepare, so the press finds them ready.
 */

/**
 * One action this block takes, as the bar's actions answer it: its `CodeBlockAction` id, its words, and the icon it drew
 * beside them when it was a button of its own.
 */
const Action = Schema.Struct({ value: Schema.String, title: Schema.String, icon: Schema.optional(Schema.String) })

const CodeBlockMenuProps = Schema.Struct({ actions: Schema.Array(Action), busy: Schema.Boolean })

const CodeBlockMenuModel = Schema.Struct({ open: Schema.Boolean })

const CodeBlockMenuMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  Approached: {},
  Picked: { value: Schema.String },
})

export const CodeBlockMenuEvents = UiSchema.TaggedEnum({ Ran: { value: Schema.String }, Approached: {} })

const styles = {
  /** The card the chevron opens: DSH's small menu, as wide as its longest entry. */
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    minWidth: '184px',
    maxWidth: 'min(360px, calc(100vw - 16px))',
    // The bar this card hangs from is the code's own (`mono`, `2xs`): a command's words are the interface's, not code.
    fontFamily: 'sans',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  glyph: css.class({ display: 'inline-flex', flex: 'none', color: 'fg-muted' }),
}

/**
 * The focus the keyboard expects back: when the menu closes, the chevron that opened it takes it again. The kit hands it
 * to a part it renders as a trigger; here the trigger is this block's own button, so the mount watches the button's own
 * `open` prop and remembers what it just was — the mount starts on a closed menu, so only a change from open to closed
 * counts. A press outside that took the focus keeps it, as `restore` in `@notrecode/web-plugin/menu` leaves it.
 */
const FocusBack = Mount.makeStream('CodeBlockMenuFocusBack', { args: { open: Schema.Boolean } }, (node: HTMLElement, initial, changes) => {
  let wasOpen = initial.open

  return changes.pipe(
    Stream.mapEffect(({ open }) =>
      Effect.sync(() => {
        const active = node.ownerDocument.activeElement
        const root = node.parentElement
        const lost = active === null || active === node.ownerDocument.body || active === node || (root !== null && root.contains(active))
        if (wasOpen && !open && node.isConnected && lost) node.focus({ preventScroll: true })
        wasOpen = open

        return Component.noop
      }),
    ),
  )
})

const CodeBlockMenuDef = Html.component({
  name: 'CodeBlockMenu',
  props: CodeBlockMenuProps,
  model: CodeBlockMenuModel,
  message: CodeBlockMenuMessage,
  events: CodeBlockMenuEvents,
})

export const CodeBlockMenu = CodeBlockMenuDef.make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: $ => $.evolve({ open: true }),
    RequestedClose: $ => $.evolve({ open: false }),
    Approached: $ => $.emit(CodeBlockMenuEvents.Approached()),
    Picked: ($, { value }) => $.evolve({ open: false }).emit(CodeBlockMenuEvents.Ran({ value })),
  },
  view: (h, model) => {
    const actions = h.props.actions
    const busy = h.props.busy
    return Menu(h, {
      key: 'actions',
      props: {
        open: model.open,
        items: actions.map(action => ({ value: action.value, label: action.title })),
        side: 'bottom',
        align: 'end',
      },
      onEmit: {
        Picked: ({ value }) => CodeBlockMenuMessage.Picked({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        RequestedOpen: () => CodeBlockMenuMessage.RequestedOpen(),
        RequestedClose: () => CodeBlockMenuMessage.RequestedClose(),
      },
      view: menu =>
        h.span.class(codeSplit).children(
          menu
            .trigger({ element: h.button })
            .attr('type', 'button')
            .attr('data-code-menu', '')
            .on('mouseenter', CodeBlockMenuMessage.Approached())
            .on('focus', CodeBlockMenuMessage.Approached())
            .on('pointerdown', ({ pointerType }) => (pointerType === 'touch' ? CodeBlockMenuMessage.Approached() : undefined))
            .onMount(FocusBack({ open: model.open }))
            .attr('aria-busy', busy ? 'true' : undefined)
            .attr('aria-label', busy ? 'Starting: more actions for this block' : 'More actions for this block')
            .class(classes(buttonClasses.secondarySm, codeSplitTrail))
            .children(...(busy ? ['Starting…'] : []), h.span.class(iconMasks.chevronDown).attr('aria-hidden', 'true')),
          menu.positioner(h.div.class(headerChip.positioner)).children(
            menu
              .popup(h.div.class(styles.popup))
              .attr('aria-label', 'This block’s commands')
              .children(
                ...actions.map(action =>
                  menu
                    .item({ element: h.div, value: action.value })
                    .class(headerChip.entry)
                    .attr('data-code-action', action.value)
                    .children(
                      ...(action.icon === undefined || !isMask(action.icon)
                        ? []
                        : [h.span.class(styles.glyph).attr('aria-hidden', 'true').children(h.span.class(iconMasks[action.icon]))]),
                      action.title,
                    ),
                ),
              ),
          ),
        ),
    })
  },
})
