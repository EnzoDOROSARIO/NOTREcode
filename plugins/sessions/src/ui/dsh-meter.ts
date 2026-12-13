import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schema } from 'effect'
import { DshSession, sessionsDshGet } from '../contracts.ts'

/**
 * A DSH session's meter line under the read-only line (`thread.composer.meter` on a `dsh:` thread): DSH's own turn and
 * step counts, in the shell meter's place and type. notrecode's meter counts notrecode's runs, and a DSH thread has none; the
 * folder is the context card's (`dshContextCard`).
 */

export const DshMeterMessage = UiSchema.TaggedEnum({
  Loaded: { session: Schema.NullOr(DshSession) },
})

export class ReadSession extends Command.Service<ReadSession>()('dsh-meter/ReadSession', { args: {}, success: DshMeterMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const client = yield* KernelClient

      return () =>
        client.invoke(sessionsDshGet, { thread: params['threadId'] ?? '' }).pipe(
          Effect.map(session => DshMeterMessage.Loaded({ session })),
          Effect.orElseSucceed(() => DshMeterMessage.Loaded({ session: null })),
        )
    }),
  )
}

// The shell meter's line (`meter-line-component.ts`): same height, inset, size and colour.
const styles = {
  line: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    minHeight: '28px',
    paddingTop: 0.5,
    paddingInline: 1,
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  figures: css.class({ marginLeft: 'auto', minWidth: 0, textAlign: 'right' }),
}

const Model = Schema.Struct({ session: Schema.NullOr(DshSession) })

export const dshMeterComponent = Html.component({ name: 'DshMeter', model: Model, message: DshMeterMessage, events: IslandEvents }).make({
  init: $ => $.set({ session: null }).run(ReadSession.make()),
  update: { Loaded: ($, { session }) => $.evolve({ session }) },
  view: (h, model) => {
    const session = model.session
    if (session === null) return h.div.class(styles.line).attr('data-dsh-meter', '').attr('aria-busy', 'true')
    return h.div
      .class(styles.line)
      .attr('data-dsh-meter', '')
      .children(
        h.span
          .class(styles.figures)
          .children(`${TextKit.plural({ count: session.turns, one: 'turn' })} · ${TextKit.plural({ count: session.steps, one: 'step' })}`),
      )
  },
})

export default {
  component: dshMeterComponent.pipe(Component.provide([ReadSession.layer], { local: true })),
  events: IslandEvents,
} satisfies IslandModule
