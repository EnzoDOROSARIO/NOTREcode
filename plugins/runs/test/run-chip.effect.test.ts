// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { slotWhenHolds } from '@notrecode/runtime-contracts/slot-when'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { RunSummary } from '../src/index.ts'
import { runChip, runsPanel } from '../src/ui-metadata.ts'
import RunChipIsland, { Message, ReadParams, Resolve, RunChipNoDeps } from '../src/ui/run-chip.ts'
import { LoadRuns, RunsMessage, RunsNoDeps, runsUrl } from '../src/ui/runs.ts'

/**
 * Owner, 2026-12-15: run ids an answer names were plain code, and a run id is a bare UUID like a thread's. The timeline
 * offers a UUID no thread answered to `markdown.inline:code`; the run chip there reads `runs.get` and links to the run
 * in the Runs panel, or stays code when no run answers (DSH's resolve-then-draw code references).
 */
describe('a run id in inline code', () => {
  it('is offered to the chip only when it is a bare UUID', () => {
    assert.strictEqual(runChip.slot, 'markdown.inline:code')
    assert.strictEqual(runChip.source.module, '@notrecode/runs/ui/run-chip')
    assert.strictEqual(RunChipIsland.events, IslandEvents)
    assert.deepStrictEqual(runsPanel.params, ['runId'])
    const draws = (value: string) => slotWhenHolds({ when: runChip.when, params: { value } })
    assert.isTrue(draws('0b6c6f9e-1111-4222-8333-444455556666'))
    for (const value of ['thread-0b6c6f9e-1111-4222-8333-444455556666', 'run_aaaaaaaa', 'a8c03454', 'runs.list']) assert.isFalse(draws(value), value)
  })

  it.effect('a run that exists is a link opening the Runs panel on it; one no run answers stays code', () =>
    Effect.gen(function* () {
      const id = '0b6c6f9e-1111-4222-8333-444455556666'
      const s = yield* HtmlScene.make(RunChipNoDeps, {})
      s.resolve(ReadParams, Message.Params({ runId: id }))
      s.expectExact(Resolve.make({ runId: id }))
      s.expect(Locator.tag('code')).toHaveText(id)
      s.resolve(Resolve, Message.Resolved({ found: { kind: 'agent.turn', state: 'completed' } }))
      s.expect(Locator.attr('data-run-chip', id)).toHaveAttribute('data-tip', 'agent.turn run · completed')
      s.click(Locator.attr('data-run-chip', id)).emitted(IslandEvents.OpenPanel({ kind: 'runs', params: { runId: id } }))
      const gone = yield* HtmlScene.make(RunChipNoDeps, {})
      gone.resolve(ReadParams, Message.Params({ runId: id }))
      gone.expectExact(Resolve.make({ runId: id }))
      gone.resolve(Resolve, Message.Missing())
      gone.expect(Locator.attr('data-run-chip')).toBeAbsent()
      gone.expect(Locator.tag('code')).toHaveText(id)
    }),
  )
})

describe('the Runs panel opened on one run', () => {
  const row = (runId: string): RunSummary => ({
    runId,
    kind: 'agent',
    threadId: null,
    state: 'completed',
    reason: null,
    pendingApproval: null,
    pendingWait: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_002_400,
  })

  it.effect('filters to it while the address bar names no filter', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunsNoDeps, {})
      s.resolve(LoadRuns, RunsMessage.Loaded({ rows: [row('run-aaaa'), row('run-bbbb')], titles: [], now: 1_700_000_062_400, focus: 'run-bbbb' }))
      s.resolve(runsUrl.reading, runsUrl.defaults)
      s.expect(Locator.attr('data-run')).toHaveCount(1)
      s.expect(Locator.attr('data-run', 'run-bbbb')).toExist()
    }),
  )
})
