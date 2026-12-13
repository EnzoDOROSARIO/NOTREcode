import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { TurnChild } from '../src/contracts.ts'
import { rowSubagentsItem } from '../src/ui-metadata.ts'
import { LoadRowSubagents, RowSubagentsMessage, RowSubagentsNoDeps } from '../src/ui/row-subagents.ts'

/**
 * A working thread's subagents under its row in the thread list (owner 2026-12-11, dshfiles' list): the running ones
 * first, three shown, "N more…", "Show less · N finished"; a delegation opens its thread, a CLI subagent its parent.
 */

const base = { finishedAt: null, result: null, detail: null, current: null, steps: [], retryBlockedBy: null, task: 'task', parent: null, depth: 0 } as const
const child = (id: string, over: Partial<TurnChild>): TurnChild => ({
  ...base,
  source: 'notrecode',
  id,
  name: id,
  state: 'running',
  model: null,
  startedAt: 1_000,
  threadId: `child-${id}`,
  callId: null,
  ...over,
})

const rows: ReadonlyArray<TurnChild> = [
  child('done-a', { state: 'finished', startedAt: 100, model: 'anthropic/claude-opus-5-5' }),
  child('apples', { startedAt: 200, model: 'deepseek/deepseek-v4.1-flash' }),
  child('cli-map', { source: 'cli', name: 'Map the plugin', startedAt: 300, threadId: null, callId: 'cli-map', model: 'haiku' }),
  child('pears', { startedAt: 400 }),
  child('crashed', { state: 'failed', startedAt: 500 }),
]

const loaded = (input: { readonly working: boolean; readonly rows: ReadonlyArray<TurnChild> }) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(RowSubagentsNoDeps, {})

    s.expectHas(LoadRowSubagents.make()).resolve(
      LoadRowSubagents,
      RowSubagentsMessage.Loaded({ threadId: 'parent', working: input.working, rows: input.rows, now: 0 }),
    )
    return s
  })

const row = (id: string) => Locator.attr('data-row-subagent', id)

describe('the running subagents under a thread row', () => {
  it.effect('fills the thread list row slot from its own island module', () =>
    Effect.sync(() => {
      assert.strictEqual(rowSubagentsItem.slot, 'thread.row.children')
      assert.deepStrictEqual(rowSubagentsItem.source, { _tag: 'Island', module: '@notrecode/delegation/ui/row-subagents' })
    }),
  )

  it.effect('shows the running ones first, three at a time, each with its model, then N more… and Show less', () =>
    Effect.gen(function* () {
      const s = yield* loaded({ working: true, rows })
      s.expect(row('apples')).toExist()
      s.expect(row('cli-map')).toExist()
      s.expect(row('pears')).toExist()
      s.expect(row('done-a')).toBeAbsent()
      s.expect(Locator.inside(row('cli-map'), Locator.text('haiku'))).toExist()
      s.expect(Locator.attr('data-row-subagents-toggle', 'more')).toHaveText('2 more…')
      s.click(Locator.attr('data-row-subagents-toggle', 'more'))
      s.expect(row('done-a')).toExist()
      s.expect(row('crashed')).toHaveAttribute('data-state', 'failed')
      s.expect(Locator.attr('data-row-subagents-toggle', 'less')).toHaveText('Show less · 2 finished')
      assert.includeMembers([...s.subscriptions], [Subscription.keyOf('thread', 'parent'), 'poll'], 'it reads again while a child runs')
    }),
  )

  it.effect('a delegation opens its own thread; a CLI subagent too old to name its turn opens the parent thread', () =>
    Effect.gen(function* () {
      const s = yield* loaded({ working: true, rows })
      s.click(row('apples')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-apples' } }))
      s.click(row('cli-map')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'parent' } }))
    }),
  )

  // Owner 2026-12-13: pressing a CLI subagent opened the parent thread, the tab already in front, so nothing happened.
  it.effect('a CLI subagent that names its turn opens its own tab, keyed by its call', () =>
    Effect.gen(function* () {
      const s = yield* loaded({ working: true, rows: [child('cli-map', { source: 'cli', threadId: null, callId: 'cli-map', turnRunId: 'turn-1' })] })
      s.click(row('cli-map')).emitted(
        IslandEvents.OpenPanel({ kind: 'delegation.subagent', params: { threadId: 'parent', runId: 'turn-1', callId: 'cli-map' } }),
      )
    }),
  )

  // Owner 2026-12-13: "claude-code/claude-opus-5-5" read as a path, and the row said nothing of how long it ran.
  it.effect('names the model without its runtime prefix, and how long each subagent has run', () =>
    Effect.gen(function* () {
      const s = yield* loaded({
        working: true,
        rows: [child('long', { model: 'claude-code/claude-opus-5-5', state: 'finished', startedAt: 0, finishedAt: 125_000 })],
      })
      s.expect(Locator.inside(row('long'), Locator.attr('data-part', 'model'))).toHaveText('claude-opus-5-5')
      s.expect(Locator.inside(row('long'), Locator.attr('data-part', 'duration'))).toHaveText('2m 05s')
    }),
  )

  it.effect('an idle row draws nothing and watches nothing', () =>
    Effect.gen(function* () {
      const s = yield* loaded({ working: false, rows: [] })
      s.expect(Locator.attr('data-row-subagents', '0')).toHaveAttribute('hidden', '')
      assert.lengthOf([...s.subscriptions], 0)
    }),
  )
})
