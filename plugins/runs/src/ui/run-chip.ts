import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes } from '@notrecode/web-plugin/design'
import { codeSpan } from '@notrecode/web-plugin/markdown-blocks'
import { Effect, Schema } from 'effect'
import { runsGet } from '../contracts.ts'
import { runsPanel } from '../ui-metadata.ts'

/**
 * A run id an answer writes as inline code (a bare UUID no thread answered), as DSH draws a code-surface reference
 * (dshfiles chat `inline-references.tsx`): the same code span in the accent, opening the Runs panel on that run. A slot
 * item of `markdown.inline:code`; the timeline offers a UUID here only once it is known to be no thread. One `runs.get`
 * finds no run for stays code.
 */

const Found = Schema.Struct({ kind: Schema.String, state: Schema.String })

export const Message = UiSchema.TaggedEnum({
  Params: { runId: Schema.String },
  Resolved: { found: Found },
  Missing: {},
  Clicked: {},
})

export class ReadParams extends Command.Service<ReadParams>()('run-chip/ReadParams', { args: {}, success: Message }) {
  static readonly layer = this.toLayer(Effect.map(IslandParams, params => () => Effect.succeed(Message.Params({ runId: params['value'] ?? '' }))))
}

/** The run behind the id (`runs.get`); any refusal reads as "no such run", and the span stays code. */
export class Resolve extends Command.Service<Resolve>()('run-chip/Resolve', { args: { runId: Schema.String }, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ runId }) =>
        client.invoke(runsGet, { runId }).pipe(
          Effect.map(run => Message.Resolved({ found: { kind: run.kind, state: run.state } })),
          Effect.orElseSucceed(() => Message.Missing()),
        )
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

const Model = Schema.Struct({ runId: Schema.String, found: Schema.NullOr(Found) })

const Def = Html.component({ name: 'RunChip', model: Model, message: Message, events: IslandEvents })

export const RunChipNoDeps = Def.make({
  init: $ => $.set({ runId: '', found: null }).run(ReadParams.make()),
  update: {
    Params: ($, { runId }) => (runId === '' ? $ : $.evolve({ runId }).run(Resolve.make({ runId }))),
    Resolved: ($, { found }) => $.evolve({ found }),
    Missing: $ => $.evolve({ found: null }),
    Clicked: $ => $.emit(IslandEvents.OpenPanel({ kind: runsPanel.id, params: { runId: $.model.runId } })),
  },
  view: (h, model) => {
    const found = model.found
    if (found === null) return h.code.class(codeSpan).children(model.runId)
    return h.button
      .attr('type', 'button')
      .class(classes(codeSpan, styles.chip))
      .attr('data-run-chip', model.runId)
      .attr('data-tip', `${found.kind} run · ${found.state}`)
      .attr('aria-label', `Run ${model.runId}, ${found.kind}, ${found.state}: open in Runs`)
      .on('click', Message.Clicked())
      .children(model.runId)
  },
})

export const RunChip = RunChipNoDeps.pipe(Component.provide([ReadParams.layer, Resolve.layer], { local: true }))

export default { component: RunChip, events: IslandEvents } satisfies IslandModule
