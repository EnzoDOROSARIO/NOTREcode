import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { agentEvents } from '@maocode/agent-loop/contracts'
import { UsageGroup, usageReport } from '@maocode/observability/contracts'
import { threadsList } from '@maocode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

/**
 * Settings › Usage as an Effect UI component: the first island in the Foldkit page (`effect-ui/island.ts`). It reads
 * its own data through kernel operations — `usage.report` grouped per thread and per model, and `threads.list` for the
 * titles a usage row names its thread by — so the shell hands it no props (`plans/30-effect-ui.md`, phase 1).
 */
export const UsageMessage = UiSchema.TaggedEnum({
  TurnFinished: {},
  SucceededLoadUsage: {
    byThread: Schema.Array(UsageGroup),
    byModel: Schema.Array(UsageGroup),
    titles: Schema.Record(Schema.String, Schema.String),
  },
  FailedLoadUsage: { message: Schema.String },
  ClickedStartThread: {},
})

/** What the island tells the page: its empty tables' "Start a thread" opens a new-thread page. */
export const UsageEvents = UiSchema.TaggedEnum({ RequestedNewThread: {} })

/**
 * The report, and the thread titles its rows use: three reads, one message. Usage is recorded by the models plugin, so a
 * turn that finished is the signal to read it again.
 */
export class LoadUsage extends Command.Service<LoadUsage>()('usage/LoadUsage', {
  args: {},
  success: UsageMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.all([
          client.invoke(usageReport, { groupBy: 'thread' }),
          client.invoke(usageReport, { groupBy: 'model' }),
          client.invoke(threadsList, { limit: 200 }),
        ]).pipe(
          Effect.match({
            onSuccess: ([byThread, byModel, page]) =>
              UsageMessage.SucceededLoadUsage({
                byThread: byThread.groups,
                byModel: byModel.groups,
                titles: Object.fromEntries(page.threads.map(thread => [thread.id, thread.title])),
              }),
            onFailure: error => UsageMessage.FailedLoadUsage({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const usageTable = css.class({
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 'md',
  fontVariantNumeric: 'tabular-nums',
  '& th, & td': {
    paddingBlock: 1,
    paddingRight: 0,
    paddingLeft: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    textAlign: 'right',
  },
  '& th:first-child': {
    maxWidth: 0,
    width: '55%',
    paddingLeft: 0,
    overflow: 'hidden',
    fontWeight: 'normal',
    textAlign: 'left',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '& td': { whiteSpace: 'nowrap' },
  '& thead th': { color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' },
  '& tr:last-child > *': { borderBottomWidth: 0 },
})

/**
 * The primary small button as a YumCSS class: Foldkit Plus recipes compile to their own runtime stylesheet, which an
 * island never loads. `buttonClasses.primarySm` (chunk B, `ui/button-classes.ts`) replaces this when the stacks merge.
 */
const primarySm = css.class({
  minHeight: '44px',
  paddingInline: 3,
  borderRadius: 'md',
  backgroundColor: 'bg-inverse',
  color: 'fg-inverse',
  fontSize: 'sm',
  fontWeight: 'medium',
  borderWidth: 0,
  cursor: 'pointer',
})

const cost = (micros: number): string => `$${(micros / 1_000_000).toFixed(micros < 10_000_000 ? 4 : 2)}`
const tokens = (count: number): string => (count < 1000 ? String(count) : `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`)

const UsageDef = Html.component({
  name: 'Usage',
  model: Schema.Struct({
    byThread: Schema.Array(UsageGroup),
    byModel: Schema.Array(UsageGroup),
    titles: Schema.Record(Schema.String, Schema.String),
    error: Schema.String,
  }),
  message: UsageMessage,
  events: UsageEvents,
})

const table = UsageDef.fragment(
  (h, options: { readonly id: string; readonly heading: string; readonly groups: ReadonlyArray<UsageGroup>; readonly label: (group: UsageGroup) => string }) =>
    h.div(
      options.groups.length === 0
        ? h.p.attr('id', `${options.id}-empty`).class(settingsNote).children(`No model calls recorded per ${options.heading.toLowerCase()} yet.`)
        : h.table
            .attr('id', options.id)
            .class(usageTable)
            .children(
              h.thead(h.tr(h.th.attr('scope', 'col').children(options.heading), h.th.attr('scope', 'col').children('Calls · Tokens · Cost'))),
              h.tbody(
                ...options.groups.map(group =>
                  h.tr
                    .key(group.key ?? 'none')
                    .children(
                      h.th.attr('scope', 'row').children(options.label(group)),
                      h.td(
                        `${group.calls} · ${tokens(group.inputTokens + group.outputTokens)} · ${group.estimatedCalls === 0 ? '' : '≈'}${cost(group.costMicros)}`,
                      ),
                    ),
                ),
              ),
            ),
    ),
)

export const UsageNoDeps = UsageDef.make({
  init: $ => $.set({ byThread: [], byModel: [], titles: {}, error: '' }).run(LoadUsage.make()),
  update: {
    TurnFinished: $ => $.run(LoadUsage.make()),
    SucceededLoadUsage: ($, { byThread, byModel, titles }) => $.evolve({ byThread, byModel, titles, error: '' }),
    FailedLoadUsage: ($, { message }) => $.evolve({ error: message }),
    ClickedStartThread: $ => $.emit(UsageEvents.RequestedNewThread()),
  },
  subscriptions: () => [
    Subscription.make(
      'turns',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, {})))).pipe(
        Stream.filter(event => event._tag === 'TurnFinished'),
        Stream.map(() => UsageMessage.TurnFinished()),
        Stream.catch(error => Stream.make(UsageMessage.FailedLoadUsage({ message: describeError(error) }))),
      ),
    ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'usage')
      .class(settingsPanel)
      .children(
        table(h, {
          id: 'usage-by-thread',
          heading: 'Thread',
          groups: model.byThread,
          label: group => (group.key === null ? 'No thread' : (model.titles[group.key] ?? group.key)),
        }),
        table(h, { id: 'usage-by-model', heading: 'Model', groups: model.byModel, label: group => group.key ?? 'Unknown' }),
        model.byThread.length === 0 &&
          model.byModel.length === 0 &&
          Button(h, { props: { type: 'button' }, onPress: UsageMessage.ClickedStartThread() })
            .attr('id', 'usage-start-thread')
            .class(primarySm)
            .children('Start a thread'),
        model.error === '' ? h.p.attr('id', 'usage-error') : h.p.attrs({ id: 'usage-error', role: 'alert' }).class(inlineError).children(model.error),
      ),
})

/** Usage on Effect UI: its Commands read through the page's connection, provided by the island at mount. */
export const Usage = UsageNoDeps.pipe(Component.provide(LoadUsage.layer))
