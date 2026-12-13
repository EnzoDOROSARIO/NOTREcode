import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Popover } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { runsWatch } from '@notrecode/runs/contracts'
import { Effect, Schema, Stream } from 'effect'
import { KeepAwakeStatus, keepAwakeStatus } from '../contracts.ts'

/**
 * The status-bar chip (`statusbar.items`): `Keeping awake · N` while an OS sleep inhibitor is held, nothing at all
 * while nothing holds it, and a popover naming the work on click — the holder's kind and its run, never a command line
 * or a path (`keepAwake.status`).
 *
 * It never polls. One read at mount, one per open of the popover, and one per lifecycle event of the runs the page
 * already watches (`runs.watch`), so a machine with nothing in flight draws nothing and costs no timer. An Effect UI
 * island (`apps/web/src/web/effect-ui/island.ts`): the shell gives it the slot and it reads through the page's own
 * connection, the same kernel checks as every other call.
 */

export const KeepAwakeChipMessage = UiSchema.TaggedEnum({
  Loaded: { status: KeepAwakeStatus },
  /** A read this page may not make, or a server that does not serve the plugin: the chip draws nothing. */
  Failed: {},
  /** The kit's popover asked to open (a press on the chip) or to close (the chip again, a press outside, Escape). */
  Opened: {},
  Closed: {},
  /** An event of a run the page watches: the holder it starts or ends is what the chip shows. */
  Refreshed: {},
})

/** `keepAwake.status`: who holds the inhibitor and why, at mount and on each open. */
export class LoadStatus extends Command.Service<LoadStatus>()('keep-awake-chip/LoadStatus', {
  args: {},
  success: KeepAwakeChipMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(keepAwakeStatus, {}).pipe(
          // A status bar reports no errors: a read nobody may make is a chip that is not there (the Portals chip's rule).
          Effect.match({
            onSuccess: status => KeepAwakeChipMessage.Loaded({ status }),
            onFailure: () => KeepAwakeChipMessage.Failed(),
          }),
        )
    }),
  )
}

const styles = {
  // DSH's quiet status segment: 20 px, a hover fill only; the status row gives a finger its 44 px target.
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    height: '20px',
    paddingInline: 0.5,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontFamily: 'sans',
    fontSize: 'xs',
    lineHeight: 'snug',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
  }),
  wrap: css.class({ display: 'inline-flex', alignItems: 'center' }),
  /** The kit's top-layer `dialog` and positioner draw nothing of their own: the card is the surface. */
  floating: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible' }),
  // Above the chip, in the top layer the kit places it in: the status row is the window's bottom edge.
  popover: css.class({
    boxSizing: 'border-box',
    width: 'min(280px, 88vw)',
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.5,
    paddingInline: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
  }),
  title: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  list: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.75 }),
  holder: css.class({ fontSize: 'sm', color: 'fg-muted', overflowWrap: 'anywhere' }),
  subject: css.class({ fontFamily: 'mono', fontSize: '2xs', color: 'fg-muted' }),
  note: css.class({ margin: 0, fontSize: '2xs', color: 'fg-muted' }),
}

const KeepAwakeChipModel = Schema.Struct({
  /** What the last read answered; `null` before the first one and after a read this page may not make. */
  status: Schema.NullOr(KeepAwakeStatus),
  open: Schema.Boolean,
})

const KeepAwakeChipDef = Html.component({ name: 'KeepAwakeChip', model: KeepAwakeChipModel, message: KeepAwakeChipMessage, events: IslandEvents })

export const KeepAwakeChipNoDeps = KeepAwakeChipDef.make({
  // One read at mount: the chip never has another source and never starts a timer.
  init: $ => $.set({ status: null, open: false }).run(LoadStatus.make()),
  update: {
    Loaded: ($, { status }) => $.evolve({ status }),
    Failed: $ => $.evolve({ status: null, open: false }),
    Opened: $ => $.evolve({ open: true }).run(LoadStatus.make()),
    Closed: $ => $.evolve({ open: false }),
    Refreshed: $ => $.run(LoadStatus.make()),
  },
  subscriptions: () => [
    // The runs the page already watches: their lifecycle events are exactly when a hold starts or ends.
    Subscription.make(
      'runs',
      // A kernel without the runs plugin (a plugin-only generation) serves none: the chip stays silent instead of failing.
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { fromNow: true })))).pipe(
        Stream.filter(watched => watched.event._tag === 'Lifecycle'),
        Stream.map(() => KeepAwakeChipMessage.Refreshed()),
        Stream.catchCause(() => Stream.empty),
      ),
    ),
  ],
  view: (h, model) => {
    const holders = model.status === null ? [] : model.status.holders
    // Idle: nothing is held, so the status bar carries no pill (and the popover, if open, goes with it).
    if (holders.length === 0) return h.span([])
    const count = holders.length
    // The kit's Popover, the page's one popover contract (golden rule 15): a press on the chip, outside it or Escape asks
    // to close, and the focus goes back to the chip.
    return h.div.class(styles.wrap).children(
      Popover(h, {
        key: 'keep-awake',
        props: { open: model.open, id: 'keep-awake-popover', triggerId: 'keep-awake-chip', side: 'top', align: 'start', sideOffset: 4, collisionPadding: 8 },
        onEmit: {
          RequestedOpen: () => KeepAwakeChipMessage.Opened(),
          RequestedClose: () => KeepAwakeChipMessage.Closed(),
          Settled: () => undefined,
        },
        view: popover => {
          const portal = popover.portal(h.dialog.class(styles.floating))
          return h.span.class(styles.wrap).children(
            popover.trigger({
              element: h.button
                .attr('id', 'keep-awake-chip')
                .attr('data-keep-awake', 'chip')
                .attr(
                  'aria-label',
                  `Keeping this machine awake: ${count === 1 ? 'one piece of work is' : `${count} pieces of work are`} holding it. Open to see what.`,
                )
                .class(styles.chip)
                .children(`Keeping awake · ${count}`),
            }),
            ...(portal === undefined
              ? []
              : [
                  portal.children(
                    popover.positioner(h.div.class(styles.floating)).children(
                      popover
                        .popup(h.div)
                        .attr('data-keep-awake', 'popover')
                        .attr('aria-label', 'Keeping this machine awake')
                        .class(styles.popover)
                        .children(
                          h.p.class(styles.title).children('Keeping this machine awake'),
                          h.ul.class(styles.list).children(
                            ...holders.map(holder =>
                              h.li
                                .attr('data-keep-awake-holder', '')
                                .class(styles.holder)
                                .children(holder.label, holder.subject === null ? [] : h.span.class(styles.subject).children(` ${holder.subject}`)),
                            ),
                          ),
                          h.p.class(styles.note).children('notrecode lets go as soon as this work ends.'),
                        ),
                    ),
                  ),
                ]),
          )
        },
      }),
    )
  },
})

/** What the chip tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const KeepAwakeChipEvents = IslandEvents

/** The chip on Effect UI: its read draws through the page's connection. */
export const KeepAwakeChip = KeepAwakeChipNoDeps.pipe(Component.provide([LoadStatus.layer]))

export default { component: KeepAwakeChip, events: KeepAwakeChipEvents } satisfies IslandModule
