import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import type { ChildActivity } from '../src/contracts.ts'
import { subagentRowsItem } from '../src/ui-metadata.ts'
import subagentRowsIsland, {
  AskStopSubagentRow,
  LoadSubagentRows,
  StopSubagentRow,
  SubagentRows,
  SubagentRowsMessage,
  SubagentRowsNoDeps,
} from '../src/ui/subagent-rows.ts'

/**
 * DSH's subagent rows in the stack above the composer (owner round 6, r6-img4/5), the delegation plugin's slot item: one
 * card per child still working. Folded, its task's title, its model, a duration that grows and ↗; unfolded, its tool
 * calls so far and its latest message, Open beside (its thread in a split) and Stop subagent, asked first.
 */

const working: ChildActivity = {
  threadId: 'child-1',
  runId: 'run-1',
  title: 'Tab + button and tab menu',
  task: 'Task: the tab menu',
  agent: 'worker',
  model: 'anthropic/claude-opus-5-5',
  state: 'running',
  startedAt: 0,
  toolCalls: 138,
  lastMessage: 'Now tab-menu.ts: title field view + focus command;\nhide Edit title in docks.',
}

const row = Locator.attr('data-subagent-row', 'run-1')
const part = (value: string) => Locator.inside(row, Locator.attr('data-subagent-row-part', value))
const action = (value: string) => Locator.inside(row, Locator.attr('data-subagent-row-action', value))

const loaded = Effect.gen(function* () {
  const s = yield* HtmlScene.make(SubagentRowsNoDeps, {})
  s.expectHas(LoadSubagentRows.make()).resolve(LoadSubagentRows, SubagentRowsMessage.Loaded({ threadId: 'parent', rows: [working], now: 1_285_000 }))
  return s
})

describe('the subagent rows of the composer stack', () => {
  it.effect('its slot item sits under the processes, and the module is the provided component', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(subagentRowsItem, {
        _tag: 'SlotItem',
        plugin: 'delegation',
        slot: 'thread.composer.dock',
        id: 'delegation.rows',
        rank: 120,
        title: 'Subagents',
        source: { _tag: 'Island', module: '@maocode/delegation/ui/subagent-rows' },
      })
      assert.strictEqual(subagentRowsIsland.component, SubagentRows)
      assert.strictEqual(subagentRowsIsland.events, IslandEvents)
    }),
  )

  it.effect('folded: the title, the model with its maker, a duration that grows, and ↗ opens its thread', () =>
    Effect.gen(function* () {
      const s = yield* loaded
      s.expect(part('title')).toHaveText('Tab + button and tab menu')
      s.expect(part('model')).toHaveText('claude-opus-5-5')
      s.expect(Locator.inside(part('model'), Locator.attr('data-maker', 'claude'))).toExist()
      s.expect(part('duration')).toHaveText('21m 25s')
      assert.includeMembers([...s.subscriptions], [Subscription.keyOf('thread', 'parent'), 'tick', 'poll'])
      s.subscription('tick', SubagentRowsMessage.Ticked({ now: 1_298_000 }))
      s.expect(part('duration')).toHaveText('21m 38s')
      s.expect(part('tool-calls')).toBeAbsent()
      s.click(action('open')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-1' } }))
    }),
  )

  it.effect('unfolded: its tool calls and latest message, and Open beside opens its thread in a split', () =>
    Effect.gen(function* () {
      const s = yield* loaded
      s.click(action('toggle'))
      s.expect(part('tool-calls')).toHaveText('Tool calls so far: 138')
      s.expect(part('message')).toHaveText('Now tab-menu.ts: title field view + focus command; hide Edit title in docks.')
      s.click(action('beside')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-1' }, beside: true }))
    }),
  )

  it.effect('Stop subagent asks first: a no stops nothing, a yes interrupts its run and the row leaves', () =>
    Effect.gen(function* () {
      const s = yield* loaded
      s.click(action('toggle'))
        .click(action('stop'))
        .expectHas(AskStopSubagentRow.make({ runId: 'run-1', title: 'Tab + button and tab menu' }))
      s.expect(action('stop')).toHaveAttribute('disabled')
      s.resolve(AskStopSubagentRow, SubagentRowsMessage.Kept({ runId: 'run-1' }))
      s.click(action('stop')).expectHas(AskStopSubagentRow.make({ runId: 'run-1', title: 'Tab + button and tab menu' }))
      s.resolve(AskStopSubagentRow, SubagentRowsMessage.ConfirmedStop({ runId: 'run-1' })).expectHas(StopSubagentRow.make({ runId: 'run-1' }))
      s.resolve(StopSubagentRow, SubagentRowsMessage.Stopped({ runId: 'run-1' }))
        .expectHas(LoadSubagentRows.make())
        .resolve(LoadSubagentRows, SubagentRowsMessage.Loaded({ threadId: 'parent', rows: [], now: 1_300_000 }))
      s.expect(row).toBeAbsent()
      s.expect(Locator.attr('data-subagent-rows', '0')).toHaveAttribute('data-empty', 'true')
      assert.deepStrictEqual([...s.subscriptions], [Subscription.keyOf('thread', 'parent')])
    }),
  )

  it.effect('a child parked on an approval marks its row, so the stack above the composer may grow for it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubagentRowsNoDeps, {})
      s.expectHas(LoadSubagentRows.make()).resolve(
        LoadSubagentRows,
        SubagentRowsMessage.Loaded({ threadId: 'parent', rows: [{ ...working, state: 'waitingApproval' }], now: 1_285_000 }),
      )
      s.expect(Locator.attr('data-dock-approval', '')).toHaveCount(1)
      const quiet = yield* loaded
      quiet.expect(Locator.attr('data-dock-approval', '')).toBeAbsent()
    }),
  )
})
