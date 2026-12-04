import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, Schema } from 'effect'
import { watchtowerDiff } from '../contracts.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * The status-bar chip (`statusbar.items`): `Watchtower · N new` while the last scan found commits the last recorded
 * report does not have yet, and nothing at all otherwise (`watchtower.diff`). Clicking it opens the Watchtower panel,
 * which names the projects and what changed.
 *
 * It never polls: one read at mount, one per open of the panel it sits beside. The weekly run kind is the scheduler, so
 * a page left open costs no timer, and a machine that never scanned draws no pill.
 */

export const WatchtowerChipMessage = UiSchema.TaggedEnum({
  Loaded: { newCommits: Schema.Int, sinceAt: Schema.NullOr(Schema.Int) },
  /** A read this page may not make, or a server that does not serve the plugin: the chip draws nothing. */
  Failed: {},
  Clicked: {},
})

/** `watchtower.diff`: the commits recorded since the last report, counted across every watched project. */
export class LoadNew extends Command.Service<LoadNew>()('watchtower-chip/LoadNew', {
  args: {},
  success: WatchtowerChipMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(watchtowerDiff, {}).pipe(
          // A status bar reports no errors: a read nobody may make is a chip that is not there.
          Effect.match({
            onSuccess: diff =>
              WatchtowerChipMessage.Loaded({ newCommits: diff.sources.reduce((total, change) => total + change.commits.length, 0), sinceAt: diff.sinceAt }),
            onFailure: () => WatchtowerChipMessage.Failed(),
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
}

const WatchtowerChipModel = Schema.Struct({
  /** Commits recorded since the last report: `0` draws no pill, and so does a read this page may not make. */
  newCommits: Schema.Int,
  sinceAt: Schema.NullOr(Schema.Int),
})

type WatchtowerChipModel = typeof WatchtowerChipModel.Type

const WatchtowerChipDef = Html.component({ name: 'WatchtowerChip', model: WatchtowerChipModel, message: WatchtowerChipMessage, events: IslandEvents })

export const WatchtowerChipNoDeps = WatchtowerChipDef.make({
  init: $ => $.set({ newCommits: 0, sinceAt: null }).run(LoadNew.make()),
  update: {
    Loaded: ($, { newCommits, sinceAt }) => $.evolve({ newCommits, sinceAt }),
    Failed: $ => $.evolve({ newCommits: 0, sinceAt: null }),
    Clicked: $ => $.emit(IslandEvents.OpenPanel({ kind: 'watchtower', params: {} })),
  },
  view: (h, model: WatchtowerChipModel) => {
    if (model.newCommits === 0) return h.span([])
    const count = model.newCommits
    return h.button
      .attr('type', 'button')
      .attr('data-watchtower', 'chip')
      .attr('aria-label', `Watchtower found ${TextKit.plural({ count: count, one: 'new commit' })} since the last report. Open the panel to see what changed.`)
      .class(styles.chip)
      .on('click', WatchtowerChipMessage.Clicked())
      .children(`Watchtower · ${count} new`)
  },
})

/** What the chip tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const WatchtowerChipEvents = IslandEvents

/** The chip on Effect UI: its read draws through the page's connection. */
export const WatchtowerChip = WatchtowerChipNoDeps.pipe(Component.provide([LoadNew.layer]))

export default { component: WatchtowerChip, events: WatchtowerChipEvents } satisfies IslandModule
