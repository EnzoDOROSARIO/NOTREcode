import { Command, Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { Effect, Schema } from 'effect'
import { MermaidDiagram, MermaidDocument } from '../diagram-frame.ts'

/**
 * One Mermaid block (`markdown.code:mermaid`): the slot hands it the fence's code as `{ text }`, and it draws the
 * diagram's sandboxed frame, its readable source first, the SVG once `pele` loads. The frame keeps its height from the
 * first paint, so the answer below does not jump when the diagram arrives.
 */

/** `source`: the fence's code, `null` while the slot has handed none (the frame keeps its place). */
export const MermaidMessage = UiSchema.TaggedEnum({ Configured: { source: Schema.NullOr(Schema.String) } })

/** The block's code, read once from the slot: a host that redraws the block with other code mounts another island. */
export class Configure extends Command.Service<Configure>()('diagrams/Configure', { args: {}, success: MermaidMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams

      return () => Effect.succeed(MermaidMessage.Configured({ source: params.text ?? null }))
    }),
  )
}

const styles = {
  frame: css.class({ display: 'block', width: '100%', height: '320px', borderWidth: '0', backgroundColor: 'bg-code' }),
  empty: css.class({ paddingBlock: 1.5, paddingInline: 1.75, color: 'fg-muted', fontSize: 'sm' }),
}

/** The block without its services: what a scene test drives. */
export const MermaidBlockNoDeps = Html.component({
  name: 'MermaidBlock',
  model: Schema.NullOr(Schema.String),
  message: MermaidMessage,
  events: IslandEvents,
}).make({
  init: $ => $.set(null).run(Configure.make()),
  update: { Configured: ($, { source }) => $.set(source) },
  view: (h, source) => {
    if (source === null) return h.div.class(styles.frame).attr('aria-busy', 'true')
    if (source.trim() === '') return h.p.class(styles.empty).attr('data-mermaid', 'empty').children('This diagram is empty.')
    return h.iframe
      .key(`mermaid:${source}`)
      .class(styles.frame)
      .attr('aria-label', 'Diagram')
      .attr('sandbox', '')
      .attr('referrerpolicy', 'no-referrer')
      .attr('data-mermaid', 'ready')
      .attr('srcdoc', MermaidDocument.code(source))
      .onMount(MermaidDiagram({ source }).pipe(Mount.map(() => Component.noop)))
  },
})

export default {
  component: MermaidBlockNoDeps.pipe(Component.provide([Configure.layer], { local: true })),
  events: IslandEvents,
} satisfies IslandModule
