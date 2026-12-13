import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { messagesWatch } from '@notrecode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, truncate } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { panelClasses, PanelParts } from '@notrecode/web-plugin/panel'
import { providerIcon } from '@notrecode/web-plugin/provider-icon'
import { stackRow } from '@notrecode/web-plugin/stack-card'
import { Clock, Effect, Schema, Stream } from 'effect'
import { delegationTurnChildren, TurnChild } from '../contracts.ts'
import { SubagentLabels } from './subagent-labels.ts'

/**
 * One CLI subagent in a tab of its own (owner 2026-12-13): a row of the thread list, the context column or a turn's list
 * opens it here, and a second press focuses this tab (the shell reuses a panel whose params match). It reads the turn's
 * subagents (`delegation.turnChildren`) for its `threadId` and `runId` params and draws the one whose id is `callId`: its
 * state, model, account and running time, what it was asked, its latest steps and its outcome, re-read while it runs.
 */

const Params = Schema.Struct({ threadId: Schema.String, runId: Schema.String, callId: Schema.String })

export const SubagentMessage = UiSchema.TaggedEnum({
  Loaded: { row: Schema.NullOr(TurnChild), now: Schema.Number, threadId: Schema.String },
  Failed: { message: Schema.String },
  Refresh: {},
  Tick: { now: Schema.Number },
  OpenedThread: {},
})

export class LoadSubagent extends Command.Service<LoadSubagent>()('subagent-panel/Load', { args: {}, success: SubagentMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = Schema.decodeUnknownOption(Params)(yield* IslandParams)

      return () =>
        Effect.gen(function* () {
          if (params._tag === 'None') return SubagentMessage.Failed({ message: 'This tab names no subagent: open one from its row.' })
          const rows = yield* client.invoke(delegationTurnChildren, { threadId: params.value.threadId, runId: params.value.runId })
          const now = yield* Clock.currentTimeMillis

          return SubagentMessage.Loaded({
            row: rows.find(row => row.id === params.value.callId) ?? null,
            now,
            threadId: params.value.threadId,
          })
        }).pipe(Effect.catch(error => Effect.succeed(SubagentMessage.Failed({ message: describeError(error) }))))
    }),
  )
}

const watchThread = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1 })))).pipe(
    Stream.map(() => SubagentMessage.Refresh()),
    Stream.catchCause(() => Stream.empty),
  )

const polls = Stream.tick('2 seconds').pipe(Stream.map(() => SubagentMessage.Refresh()))
const ticks = Stream.tick('1 second').pipe(Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, now => SubagentMessage.Tick({ now }))))

const styles = {
  meta: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, color: 'fg-muted', fontSize: 'sm' }),
  part: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1, marginTop: 3 }),
  label: css.class({ color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  text: css.class({ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 'sm' }),
  steps: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  step: css.class({ display: 'flex', gap: 1, fontSize: 'sm', color: 'fg-muted' }),
  failed: css.class({ color: 'danger-ink' }),
}

const Model = Schema.Struct({
  threadId: Schema.String,
  row: Schema.NullOr(TurnChild),
  now: Schema.Number,
  loaded: Schema.Boolean,
  error: Schema.String,
})

const Def = Html.component({ name: 'SubagentPanel', model: Model, message: SubagentMessage, events: IslandEvents })

export const SubagentPanelNoDeps = Def.make({
  init: $ => $.set({ threadId: '', row: null, now: 0, loaded: false, error: '' }).run(LoadSubagent.make()),
  update: {
    Loaded: ($, { row, now, threadId }) => $.evolve({ row, now, threadId, loaded: true, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message, loaded: true }),
    Refresh: $ => $.run(LoadSubagent.make()),
    Tick: ($, { now }) => $.evolve({ now }),
    OpenedThread: $ => ($.model.threadId === '' ? $ : $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: $.model.threadId } }))),
  },
  subscriptions: ({ model }) => {
    const running = model.row?.state === 'running'
    return [
      model.threadId !== '' && running ? Subscription.make('thread', model.threadId, watchThread) : false,
      running ? Subscription.make('poll', polls) : false,
      running ? Subscription.make('tick', ticks) : false,
    ]
  },
  view: (h, model) => {
    const row = model.row
    if (model.error !== '')
      return h.section
        .class(panelClasses.pageLane)
        .children(PanelParts.error(h, { message: model.error, action: { label: 'Retry', onPress: SubagentMessage.Refresh() } }))
    if (!model.loaded) return h.section.class(panelClasses.pageLane).children(PanelParts.loading(h, { label: 'Reading the subagent' }))
    if (row === null)
      return h.section.class(panelClasses.pageLane).children(
        PanelParts.empty(h, {
          title: 'This subagent is no longer in its turn’s list',
          text: 'Its thread still holds the turn that started it.',
          action: { label: 'Open its thread', onPress: SubagentMessage.OpenedThread() },
        }),
      )
    const steps = row.steps
    return h.section
      .class(panelClasses.pageLane)
      .attr('data-panel-page', '')
      .attr('data-subagent-panel', row.id)
      .attr('data-state', row.state)
      .children(
        PanelParts.header(h, { title: row.name }),
        h.div
          .class(styles.meta)
          .children(
            row.state === 'running'
              ? h.span.class(stackRow.spinner).attr('aria-label', 'Running')
              : h.span.class(row.state === 'failed' ? styles.failed : styles.part).children(row.state === 'failed' ? 'Failed' : 'Finished'),
            row.model !== null &&
              h.span
                .class(styles.part)
                .children(
                  providerIcon(h, { agent: '', provider: '', model: row.model }),
                  h.span.class(truncate).children(SubagentLabels.shortModel(row.model)),
                ),
            row.account !== undefined && h.span.children(row.account),
            h.span.attr('data-part', 'elapsed').children(SubagentLabels.elapsed(row, model.now)),
            h.button.attr('type', 'button').class(buttonClasses.secondarySm).on('click', SubagentMessage.OpenedThread()).children('Open its thread'),
          ),
        h.div.class(styles.section).children(h.span.class(styles.label).children('Asked'), h.p.class(styles.text).children(row.task)),
        steps.length > 0 &&
          h.div.class(styles.section).children(
            h.span.class(styles.label).children(row.state === 'running' ? 'Doing' : 'Steps'),
            h.ol.class(styles.steps).children(
              ...steps.map((step, index) =>
                h.li
                  .key(`${String(step.at)}-${String(index)}`)
                  .class(step.state === 'failed' ? classes(styles.step, styles.failed) : styles.step)
                  .children(step.text),
              ),
            ),
          ),
        (row.detail ?? row.result) !== null &&
          h.div
            .class(styles.section)
            .children(
              h.span.class(styles.label).children(row.state === 'failed' ? 'Why it failed' : 'Answer'),
              h.p.class(row.state === 'failed' ? classes(styles.text, styles.failed) : styles.text).children(row.detail ?? row.result ?? ''),
            ),
      )
  },
})

export const SubagentPanel = SubagentPanelNoDeps.pipe(Component.provide([LoadSubagent.layer], { local: true }))

export default { component: SubagentPanel, events: IslandEvents } satisfies IslandModule
