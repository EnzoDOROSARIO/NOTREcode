import { exposeTools, type ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { bestofCancel, bestofCompare, bestofDiscard, bestofGet, bestofList, bestofStart } from './contracts.ts'

const candidateLine = '{index}  {label}  {state}[[ ({reason|firstLine|head:60})]]  {threadId}'
const batchLine = '{id|head:8}  {base|default:shared}  {task|firstLine|head:60}'

/**
 * The six operations on every channel from one declaration: agent tool, MCP tool, generated `notre best-of …` command
 * with flags from the Schemas, and a web palette action. The comparison is a table, because that is how a person
 * decides between attempts.
 */
export const entries: ReadonlyArray<ToolExposure> = [
  {
    _tag: 'Tool',
    operation: bestofStart.id,
    title: 'Start a best-of-N batch',
    cli: { path: ['best-of', 'start'] },
    render: { _tag: 'Text', lines: [{ each: 'batch.candidates', lines: [candidateLine] }, '{note}'] },
  },
  {
    _tag: 'Tool',
    operation: bestofGet.id,
    cli: { path: ['best-of', 'show'], positional: ['batch'] },
    render: { _tag: 'Text', lines: ['{task}', { each: 'candidates', lines: [candidateLine] }] },
  },
  {
    _tag: 'Tool',
    operation: bestofList.id,
    cli: { path: ['best-of', 'list'] },
    render: { _tag: 'Text', lines: [{ each: '', lines: [batchLine], empty: 'no batch on this thread; notre best-of start --task <task>' }] },
  },
  {
    _tag: 'Tool',
    operation: bestofCompare.id,
    cli: { path: ['best-of', 'compare'], positional: ['batch'] },
    render: {
      _tag: 'Table',
      rows: 'candidates',
      columns: [
        { label: '#', value: '{index}' },
        { label: 'label', value: '{label}' },
        { label: 'run', value: '{state}' },
        { label: 'checks', value: '{checks|pick:reason|default:not run}' },
        { label: 'files', value: '{diffstat|pick:files|count|default:0}' },
        { label: '+/-', value: '{diffstat|pick:added|default:0}/{diffstat|pick:removed|default:0}' },
        { label: 'cost', value: '{usage|pick:costMicros|dollars|default:none}' },
        { label: 'model', value: '{model|default:default}' },
      ],
      after: ['{note}', 'recommended: {recommended|default:none} ({ranking|first|pick:why})'],
    },
  },
  {
    _tag: 'Tool',
    operation: bestofCancel.id,
    cli: { path: ['best-of', 'cancel'], positional: ['batch'] },
    render: { _tag: 'Text', lines: ['cancelled {cancelled|count} attempt(s) of {batch.id|head:8}', { each: 'batch.candidates', lines: [candidateLine] }] },
  },
  {
    _tag: 'Tool',
    operation: bestofDiscard.id,
    destructive: true,
    cli: { path: ['best-of', 'discard'], positional: ['batch'] },
    render: {
      _tag: 'Text',
      lines: [
        { each: 'discarded', lines: ['{index}  {workspace}[[ refused: {reason|firstLine|head:120}]]'], empty: 'nothing to discard' },
        'kept: {kept|join:,|default:none}',
      ],
    },
  },
]

export const exposures = exposeTools({ name: 'best-of', entries: [...entries] })
