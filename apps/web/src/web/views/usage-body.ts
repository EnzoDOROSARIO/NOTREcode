import type { UsageGroup } from '@maocode/observability/contracts'
import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import type { KernelClient } from '../kernel-client.ts'
import { LoadUsage, Message, type Model, StartedThread, type UsageOut } from './usage.ts'
import { ButtonStyles, pressable } from '../ui/button.ts'

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, UsageOut, KernelClient>>(message, {
    Refresh: () => ({ model, commands: [LoadUsage()] }),
    ReceivedUsage: ({ byThread, byModel }) => ({ model: { ...model, byThread, byModel, error: '' } }),
    StartThread: () => ({ model, outMessage: StartedThread.make({}) }),
    Failed: ({ message: error }) => ({ model: { ...model, error } }),
  })

const cost = (micros: number): string => `$${(micros / 1_000_000).toFixed(micros < 10_000_000 ? 4 : 2)}`

const tokens = (count: number): string => (count < 1000 ? String(count) : `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`)

interface Inputs {
  /** Thread titles by id, so a usage row names its thread instead of its id. */
  readonly titles: Readonly<Record<string, string>>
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

const groupRow = (group: UsageGroup, label: string, h: HtmlBuilder<Message>) =>
  h.keyed('tr')(
    group.key ?? 'none',
    [],
    [
      h.th([h.Scope('row')], [label]),
      h.td([], [`${group.calls} · ${tokens(group.inputTokens + group.outputTokens)} · ${group.estimatedCalls === 0 ? '' : '≈'}${cost(group.costMicros)}`]),
    ],
  )

const table = (options: {
  readonly id: string
  readonly heading: string
  readonly groups: ReadonlyArray<UsageGroup>
  readonly label: (group: UsageGroup) => string
  readonly h: HtmlBuilder<Message>
}) => {
  const h = options.h
  return h.div(
    [],
    [
      options.groups.length === 0
        ? h.p([h.Id(`${options.id}-empty`), h.Class(settingsNote)], [`No model calls recorded per ${options.heading.toLowerCase()} yet.`])
        : h.table(
            [h.Id(options.id), h.Class(usageTable)],
            [
              h.thead([], [h.tr([], [h.th([h.Scope('col')], [options.heading]), h.th([h.Scope('col')], ['Calls · Tokens · Cost'])])]),
              h.tbody(
                [],
                options.groups.map(group => groupRow(group, options.label(group), h)),
              ),
            ],
          ),
    ],
  )
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) =>
  h.section(
    [h.Id('usage'), h.Class(settingsPanel)],
    [
      table({
        id: 'usage-by-thread',
        heading: 'Thread',
        groups: model.byThread,
        label: group => (group.key === null ? 'No thread' : (inputs.titles[group.key] ?? group.key)),
        h,
      }),
      table({ id: 'usage-by-model', heading: 'Model', groups: model.byModel, label: group => group.key ?? 'Unknown', h }),
      // Nothing recorded anywhere: the one next action is a thread that records a call.
      ...(model.byThread.length === 0 && model.byModel.length === 0
        ? [
            Button.view(
              {
                label: 'Start a thread',
                style: ButtonStyles.primarySm,
                onClick: Message.StartThread(),
                attributes: { button: [h.Id('usage-start-thread'), h.Class(pressable)] },
              },
              h,
            ),
          ]
        : []),
      model.error === '' ? h.p([h.Id('usage-error')], []) : h.p([h.Id('usage-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
    ],
  ),
)

export const body: Bundle.Body<Model, Message, void, UsageOut, KernelClient, Inputs> = { update, view }
