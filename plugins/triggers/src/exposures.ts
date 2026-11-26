import type { Exposure } from '@maocode/mcp/contracts'
import {
  triggersCreate,
  triggersDisable,
  triggersEnable,
  triggersFire,
  triggersGet,
  triggersHistory,
  triggersList,
  triggersRemove,
  triggersSources,
  triggersUpdate,
  wakeMe,
} from './contracts.ts'

const triggerLine = '{id}\t{enabled|yes:on}{enabled|no:off}\t{source.type}\t{summary}\t{fires} fire{fires|map:1=,*=s}\t{name}'

const fireLine = '{at|time}\t{outcome}\t{triggerId}\t{reason}'

/**
 * The triggers offered as tools, with how `mao triggers …` (and the TUI and web palette) show them. `wake.me` is
 * `mao wake <thread> on …` (hand-written: its source word and target are positional); `triggers.remove` is the generated
 * `mao triggers remove <id> --yes`.
 */
export const triggerExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: triggersList.id,
    cli: { capabilities: [], flags: { threadId: 'thread' } },
    render: { _tag: 'Text', lines: [{ each: '', lines: [triggerLine], empty: 'no triggers yet; `mao wake <thread> on timer 30m` creates one.' }] },
  },
  // The whole definition, source config included: pretty JSON is its rendering.
  { _tag: 'Tool', operation: triggersGet.id, cli: { capabilities: [], path: ['triggers', 'show'], aliases: [['triggers', 'get']] } },
  {
    _tag: 'Tool',
    operation: triggersHistory.id,
    cli: { capabilities: [], positional: ['id'] },
    render: { _tag: 'Text', lines: [{ each: '', lines: [fireLine], empty: 'nothing fired yet.' }] },
  },
  {
    _tag: 'Tool',
    operation: triggersSources.id,
    cli: { capabilities: [] },
    render: { _tag: 'Text', lines: [{ each: '', sort: 'type', lines: ['{type}\t{description}'] }] },
  },
  { _tag: 'Tool', operation: triggersCreate.id },
  { _tag: 'Tool', operation: triggersUpdate.id },
  { _tag: 'Tool', operation: triggersEnable.id, cli: { capabilities: [] }, render: { _tag: 'Text', lines: [triggerLine] } },
  { _tag: 'Tool', operation: triggersDisable.id, cli: { capabilities: [] }, render: { _tag: 'Text', lines: [triggerLine] } },
  { _tag: 'Tool', operation: triggersFire.id, render: { _tag: 'Text', lines: [fireLine] } },
  { _tag: 'Tool', operation: wakeMe.id },
  {
    _tag: 'Tool',
    operation: triggersRemove.id,
    destructive: true,
    cli: { capabilities: [], path: ['triggers', 'remove'] },
    render: {
      _tag: 'Text',
      lines: [
        { when: '{removed|yes:1}', lines: ['removed {@input.id}; its history stays (mao triggers history {@input.id}).'] },
        { when: '{removed|no:1}', lines: ['no trigger {@input.id}.'] },
      ],
    },
  },
]
