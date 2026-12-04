import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, Schema, Stream } from 'effect'
import { installationUpdates } from '../contracts.ts'
import { UpdateSignal } from './update-signal.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * The status bar's `Update · N` (owner round 9, dshfiles' `UpdateStatusItem`): how many revisions the maocode checkout
 * is behind its remote branch as last fetched (`installation.updates`), and nothing at all while it is not behind, a
 * read this page may not make, or a maocode that runs from no checkout. A press opens the Update maocode panel.
 *
 * It never fetches and never polls: one read at mount, then whatever the panel learns (a fetch, an update) through the
 * page's `UpdateSignal`. Fetching is a person's press in the panel.
 */

export const UpdateChipMessage = UiSchema.TaggedEnum({
  Loaded: { behind: Schema.Int },
  Clicked: {},
})

/** `installation.updates`: the count the chip shows; a failure is a chip that is not there. */
export class LoadBehind extends Command.Service<LoadBehind>()('update-chip/LoadBehind', {
  args: {},
  success: UpdateChipMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(installationUpdates, {}).pipe(
          Effect.match({
            onSuccess: status => UpdateChipMessage.Loaded({ behind: status.behind }),
            onFailure: () => UpdateChipMessage.Loaded({ behind: 0 }),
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
    gap: 0.5,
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
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
  }),
  // DSH's download mark (lucide `download`), filled by the text colour.
  icon: css.class({
    display: 'inline-flex',
    flex: 'none',
    width: '12px',
    height: '12px',
    backgroundColor: 'currentColor',
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
    maskSize: 'contain',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'/%3E%3Cpath d='M7 10l5 5 5-5'/%3E%3Cpath d='M12 15V3'/%3E%3C/svg%3E")`,
  }),
}

const UpdateChipModel = Schema.Struct({
  /** Revisions the checkout is behind: `0` draws nothing. */
  behind: Schema.Int,
})

type UpdateChipModel = typeof UpdateChipModel.Type

const UpdateChipDef = Html.component({ name: 'UpdateChip', model: UpdateChipModel, message: UpdateChipMessage, events: IslandEvents })

export const UpdateChipNoDeps = UpdateChipDef.make({
  init: $ => $.set({ behind: 0 }).run(LoadBehind.make()),
  subscriptions: () => [Subscription.make('panel', UpdateSignal.changes.pipe(Stream.map(behind => UpdateChipMessage.Loaded({ behind }))))],
  update: {
    Loaded: ($, { behind }) => $.evolve({ behind }),
    Clicked: $ => $.emit(IslandEvents.OpenPanel({ kind: 'maocode-update', params: {} })),
  },
  view: (h, model: UpdateChipModel) => {
    if (model.behind === 0) return h.span([])
    return h.button
      .attr('type', 'button')
      .attr('data-maocode-update', 'chip')
      .attr('aria-label', `${TextKit.plural({ count: model.behind, one: 'new maocode revision' })}: open Update maocode to review them`)
      .class(styles.chip)
      .on('click', UpdateChipMessage.Clicked())
      .children(h.span.class(styles.icon).attr('aria-hidden', 'true'), `Update · ${model.behind}`)
  },
})

/** The chip on Effect UI: its read draws through the page's connection. */
export const UpdateChip = UpdateChipNoDeps.pipe(Component.provide([LoadBehind.layer]))

export default { component: UpdateChip, events: IslandEvents } satisfies IslandModule
