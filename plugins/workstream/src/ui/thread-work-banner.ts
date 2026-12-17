import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { isNotExposed, KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { stackCard, stackIcons, stackReadable, stackRow, stackText } from '@notrecode/web-plugin/stack-card'
import { Effect, Schema } from 'effect'
import { workstreamBoard } from '../contracts.ts'

/**
 * The thread's work in the stack above the composer (owner 2026-12-17, the automations banner's twin): the items and asks
 * this thread works on, from the same `workstream.board` read as the context column's card. Folded it is one line: how
 * many landed of how many, and the first one still open with its stage; a press unfolds every row, and a row opens the
 * Workstreams panel on it. A thread with no linked work draws nothing.
 */

const Row = Schema.Struct({ key: Schema.String, title: Schema.String, stage: Schema.String, stageText: Schema.String })

export const ThreadWorkBannerMessage = UiSchema.TaggedEnum({
  Started: { threadId: Schema.String },
  Loaded: { rows: Schema.Array(Row) },
  Failed: { message: Schema.String },
  ToggledOpen: {},
  Opened: { key: Schema.String },
})
const Model = Schema.Struct({ threadId: Schema.String, rows: Schema.Array(Row), error: Schema.String, open: Schema.Boolean })

const finished = new Set(['landed', 'closed'])

export class StartThreadWork extends Command.Service<StartThreadWork>()('thread-work-banner/Start', {
  args: {},
  success: ThreadWorkBannerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const threadId = (yield* IslandParams).threadId ?? ''

      return () => Effect.succeed(ThreadWorkBannerMessage.Started({ threadId }))
    }),
  )
}

export class LoadThreadWork extends Command.Service<LoadThreadWork>()('thread-work-banner/Load', {
  args: { threadId: Schema.String },
  success: ThreadWorkBannerMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId }) =>
        client.invoke(workstreamBoard, { threadId }).pipe(
          Effect.map(board =>
            ThreadWorkBannerMessage.Loaded({
              rows: board.rows.map(row => ({ key: row.key, title: row.title, stage: row.stage, stageText: row.stageText })),
            }),
          ),
          Effect.catch(error =>
            Effect.succeed(
              isNotExposed(error)
                ? ThreadWorkBannerMessage.Loaded({ rows: [] })
                : ThreadWorkBannerMessage.Failed({ message: `Could not read the thread's work: ${describeError(error)}` }),
            ),
          ),
        )
    }),
  )
}

const styles = {
  part: css.class({ display: 'flex', flexDirection: 'column' }),
  fold: css.class({
    display: 'flex',
    flex: 1,
    alignItems: 'center',
    gap: 1,
    minWidth: 0,
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
    '&[aria-expanded="true"] > [data-part="work-chevron"]': { transform: 'rotate(90deg)' },
  }),
  chevron: css.class({ color: 'fg-muted' }),
  count: css.class({ flex: 'none', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  rows: css.class({ display: 'flex', flexDirection: 'column', paddingBottom: 0.5 }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1.5,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  }),
  title: css.class({ minWidth: 0, flex: 1, color: 'fg' }),
  stage: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', whiteSpace: 'nowrap' }),
}

const Def = Html.component({ name: 'ThreadWorkBanner', model: Model, message: ThreadWorkBannerMessage, events: IslandEvents })

export const ThreadWorkBannerNoDeps = Def.make({
  init: $ => $.set({ threadId: '', rows: [], error: '', open: false }).run(StartThreadWork.make()),
  update: {
    Started: ($, { threadId }) => (threadId === '' ? $.evolve({ threadId }) : $.evolve({ threadId }).run(LoadThreadWork.make({ threadId }))),
    Loaded: ($, { rows }) => $.evolve({ rows, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    ToggledOpen: $ => $.evolve({ open: !$.model.open }),
    Opened: ($, { key }) => $.emit(IslandEvents.OpenPanel({ kind: 'workstream.work', params: { thread: $.model.threadId, item: key } })),
  },
  view: (h, model) => {
    if (model.rows.length === 0 && model.error === '') return h.div.attr('data-part', 'thread-work').attr('hidden', '')
    const landed = model.rows.filter(row => finished.has(row.stage)).length
    const next = model.rows.find(row => !finished.has(row.stage))
    const workRow = (row: typeof Row.Type) =>
      h.button
        .key(row.key)
        .attr('type', 'button')
        .class(classes(styles.row, phoneTargets))
        .attr('data-thread-work-row', row.key)
        .on('click', ThreadWorkBannerMessage.Opened({ key: row.key }))
        .children(
          h.span.class(classes(styles.title, stackText)).attrs(stackReadable(row.title)).children(row.title),
          h.span.class(styles.stage).children(row.stageText),
        )
    return h.div
      .class(classes(stackCard, styles.part))
      .attr('data-part', 'thread-work')
      .attr('aria-label', 'Workstream')
      .children(
        h.div.class(classes(stackRow.line, phoneTargets)).children(
          h.button
            .attr('type', 'button')
            .class(styles.fold)
            .attr('data-thread-work-action', 'toggle')
            .attr('aria-expanded', model.open ? 'true' : 'false')
            .on('click', ThreadWorkBannerMessage.ToggledOpen())
            .children(
              h.span.class(classes(stackIcons.chevron, styles.chevron)).attr('data-part', 'work-chevron').attr('aria-hidden', 'true'),
              h.span.class(stackRow.word).children('Workstream'),
              h.span
                .class(styles.count)
                .attr('data-part', 'thread-work-count')
                .children(`${String(landed)}/${String(model.rows.length)}`),
              !model.open && next !== undefined && h.span.class(classes(stackRow.title, stackText)).attr('data-part', 'thread-work-next').children(next.title),
              !model.open && next !== undefined && h.span.class(styles.stage).children(next.stageText),
            ),
        ),
        model.open && h.div.class(styles.rows).children(...model.rows.map(workRow)),
        model.error !== '' && h.p.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

export const ThreadWorkBanner = ThreadWorkBannerNoDeps.pipe(Component.provide([StartThreadWork.layer, LoadThreadWork.layer], { local: true }))

export default { component: ThreadWorkBanner, events: IslandEvents } satisfies IslandModule
