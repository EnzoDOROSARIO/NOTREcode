import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { classes } from '@notrecode/web-plugin/design'
import { codeSpan } from '@notrecode/web-plugin/markdown-blocks'
import { pageOperations } from '@notrecode/web-plugin/page-sources'
import { Effect, Schema } from 'effect'
import { operationsPanel } from '../ui-metadata.ts'

/**
 * An operation id an answer writes as inline code (`runs.list`, `agent.interrupt`), as DSH draws a code-surface reference
 * (dshfiles chat `inline-references.tsx`): the same code span, in the accent, opening the Operations panel on that
 * operation. A slot item of `markdown.inline:code`, drawn only for operation-shaped spans; one the page's enabled plugins
 * do not serve (`pageOperations`: `foo.ts`, a removed operation) stays code.
 */

export const Message = UiSchema.TaggedEnum({
  /** The span's text, and whether the page serves an operation of that id. */
  Params: { id: Schema.String, known: Schema.Boolean },
  Clicked: {},
})

export class ReadParams extends Command.Service<ReadParams>()('operation-chip/ReadParams', { args: {}, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.map(IslandParams, params => () => {
      const id = params['value'] ?? ''
      return Effect.succeed(Message.Params({ id, known: id !== '' && pageOperations.serves([id]) }))
    }),
  )
}

const styles = {
  chip: css.class({
    borderWidth: 0,
    color: 'accent-ink',
    lineHeight: 'inherit',
    cursor: 'pointer',
    textUnderlineOffset: '2px',
    _hover: { textDecoration: 'underline' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
  }),
}

const Model = Schema.Struct({ id: Schema.String, known: Schema.Boolean })

const Def = Html.component({ name: 'OperationChip', model: Model, message: Message, events: IslandEvents })

export const OperationChipNoDeps = Def.make({
  init: $ => $.set({ id: '', known: false }).run(ReadParams.make()),
  update: {
    Params: ($, { id, known }) => $.evolve({ id, known }),
    Clicked: $ => $.emit(IslandEvents.OpenPanel({ kind: operationsPanel.id, params: { operation: $.model.id } })),
  },
  view: (h, model) =>
    model.known
      ? h.button
          .attr('type', 'button')
          .class(classes(codeSpan, styles.chip))
          .attr('data-operation-chip', model.id)
          .attr('data-tip', 'Open in Operations')
          .attr('aria-label', `Operation ${model.id}: open in Operations`)
          .on('click', Message.Clicked())
          .children(model.id)
      : h.code.class(codeSpan).children(model.id),
})

export const OperationChip = OperationChipNoDeps.pipe(Component.provide([ReadParams.layer], { local: true }))

export default { component: OperationChip, events: IslandEvents } satisfies IslandModule
