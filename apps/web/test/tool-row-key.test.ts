import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage, MessagePart } from '@notrecode/threads/contracts'
import { type Item, timelineItems, type TimelineInput } from '../src/web/timeline.ts'

/**
 * A tool row's key is what the timeline draws by: the same call keeps one row, and therefore one open disclosure and
 * one focused head, from the running step to the step's posted message. `agent.step`'s stamp and the live step carry
 * the same `{ runId, step }`, so both projections key a stamped call by it.
 */

const message = (seq: number, parts: ReadonlyArray<MessagePart>): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts,
  author: { id: 'agent:default', kind: 'agent', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const stamp = (runId: string, step: number): MessagePart => ({ _tag: 'Extension', kind: 'agent.step', data: { runId, step } })
const call = (callId: string, tool = 'demo.write'): MessagePart => ({ _tag: 'ToolCall', callId, tool, input: {} })

const input = (overrides: Partial<TimelineInput>): TimelineInput => ({
  messages: [],
  live: { runId: '', step: 0, text: '', calls: [] },
  toolStatus: {},
  me: 'web-dev',
  defaultAuthor: 'agent:default',
  busy: false,
  ...overrides,
})

const liveStep = (runId: string, step: number, callIds: ReadonlyArray<string>) => ({
  runId,
  step,
  text: '',
  calls: callIds.map(callId => ({ callId, operationId: 'demo.write', input: {} })),
})

// Settled calls side by side draw as one group (`Calls`): its calls are the same rows.
const toolRows = (items: ReadonlyArray<Item>) =>
  items.flatMap(item => {
    if (item._tag === 'Tool') return [item]
    return item._tag === 'Calls' ? item.calls : []
  })

describe('a tool row keeps its key from the live step to its posted message', () => {
  it('keys the same stamped call alike while it runs and once its message is posted', () => {
    const running = toolRows(timelineItems(input({ busy: true, live: liveStep('r1', 2, ['c1']) })))
    assert.deepStrictEqual(
      running.map(row => row.callId),
      ['c1'],
      'the live step draws the call',
    )

    const posted = message(2, [stamp('r1', 2), call('c1')])
    const settled = toolRows(timelineItems(input({ messages: [posted], busy: true, live: liveStep('r1', 2, ['c1']) })))
    assert.deepStrictEqual(
      settled.map(row => row.callId),
      ['c1'],
      'the posted step replaces the live row, one row only',
    )

    assert.strictEqual(running[0]?.key, settled[0]?.key, 'one row identity across the handoff')
    assert.notStrictEqual(running[0]?.key, 'live:c1', 'not the provider call id alone')
  })

  it('keeps two stamped steps that reuse a provider call id apart', () => {
    const posted = [message(2, [stamp('r1', 1), call('c1')]), message(3, [stamp('r1', 2), call('c1')])]
    // The run is over, so its calls fold: open the fold to read the rows.
    const keys = toolRows(timelineItems(input({ messages: posted, expanded: ['fold:r1'] }))).map(row => row.key)
    assert.strictEqual(keys.length, 2)
    assert.strictEqual(new Set(keys).size, 2, 'the step disambiguates the call id')

    const running = toolRows(timelineItems(input({ busy: true, live: liveStep('r1', 2, ['c1']) })))
    assert.strictEqual(running[0]?.key, keys[1], 'the running step is the second step, not the first')
  })

  it("keeps a live step's row when posted step 1 reused its call id", () => {
    const posted = message(2, [stamp('r1', 1), call('c1'), { _tag: 'ToolResult', callId: 'c1', output: {}, isError: false }])
    const rows = toolRows(timelineItems(input({ messages: [posted], busy: true, live: liveStep('r1', 2, ['c1']) })))
    assert.deepStrictEqual(
      rows.map(row => row.key),
      ['tool:r1:1:c1', 'tool:r1:2:c1'],
    )
    assert.strictEqual(rows[1]?.result, undefined)
  })

  it('keeps two runs that reuse a provider call id apart', () => {
    const posted = message(2, [stamp('r2', 1), call('c1')])
    const [settled] = toolRows(timelineItems(input({ messages: [posted], busy: true, live: liveStep('r1', 1, ['c1']) })))
    const [running] = toolRows(timelineItems(input({ busy: true, live: liveStep('r1', 1, ['c1']) })))
    assert.notStrictEqual(running?.key, settled?.key, 'a call id reused by another run is another row')
  })

  it('falls back to the message part for unstamped history', () => {
    const posted = message(2, [{ _tag: 'Text', text: 'Before' }, call('c1')])
    const [settled] = toolRows(timelineItems(input({ messages: [posted] })))
    assert.strictEqual(settled?.key, 'm2:1', 'no stamp, the part it sits at, as before')

    const stamped = message(3, [stamp('r1', 1), call('c1')])
    const [keyed] = toolRows(timelineItems(input({ messages: [stamped] })))
    assert.notStrictEqual(keyed?.key, 'm3:1', 'a stamped step is keyed by its identity, not its position')
  })
})
