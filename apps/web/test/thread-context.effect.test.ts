// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  ApprovePlan,
  LoadContext,
  type Report,
  SetAgentMode,
  ThreadContextEvents,
  ThreadContextMessage,
  ThreadContextNoDeps,
} from '../src/web/views/thread-context-component.ts'
import { type ThreadHeaderFacts, threadHeaderChannels } from '../src/web/views/thread-header-facts.ts'

/**
 * The thread's context as an Effect UI component, drawn twice per tab: the window meter in the header, and plan mode
 * above the composer (with the meter beside it on a phone). It reads `agent.context` itself, switches `agent.mode` and
 * approves a plan (`agent.plan.approve`); the build turn an approval starts is the panel's to follow.
 */

const facts = (seed: Partial<ThreadHeaderFacts> = {}): ThreadHeaderFacts => ({ scope: '', threadId: 't1', runId: '', runActive: false, ...seed })

const report = (seed: Partial<Report> = {}): Report => ({
  through: 4,
  mode: 'build',
  used: 42_000,
  size: 100_000,
  percent: 42,
  compactAt: 80_000,
  prefixTokens: 12_000,
  cache: { calls: 3, hitPercent: 80 },
  sections: [
    { section: 'system', tokens: 12_000, percent: 29, prefix: true },
    { section: 'tools', tokens: 30_000, percent: 71, prefix: false },
  ],
  compaction: { wouldRun: false, pruneResults: 2, pruneTokens: 1_500, summarizeMessages: 0, summarizeTokens: 0 },
  ...seed,
})

const headerMeter = Locator.attr('id', 'context-meter')
const barMeter = Locator.attr('id', 'context-meter-bar')
const sheet = Locator.attr('id', 'context-sheet')
const toggle = Locator.attr('id', 'plan-toggle')
const approve = Locator.attr('id', 'plan-approve')

/** The composer's part on `panel`: its first read answered with `first`. */
const composer = (panel: string, first: Report = report(), seed: Partial<ThreadHeaderFacts> = {}) =>
  Effect.gen(function* () {
    threadHeaderChannels.of(panel).publish(facts(seed))
    const s = yield* HtmlScene.make(ThreadContextNoDeps, { panel, part: 'composer' })
    s.expectHas(LoadContext.make({ threadId: 't1' })).resolve(LoadContext, ThreadContextMessage.Loaded({ threadId: 't1', report: first }))
    return s
  })

describe('the context meter in the header', () => {
  it.effect('a new thread has no meter; an open one waits for the first read and draws what it answered', () =>
    Effect.gen(function* () {
      threadHeaderChannels.of('c-new').publish(facts({ threadId: '' }))
      const empty = yield* HtmlScene.make(ThreadContextNoDeps, { panel: 'c-new', part: 'header' })
      empty.expect(headerMeter).toBeAbsent()

      threadHeaderChannels.of('c-head').publish(facts())
      const s = yield* HtmlScene.make(ThreadContextNoDeps, { panel: 'c-head', part: 'header' })
      // The composer's part reads after every finished turn; the header's draws what it read.
      assert.deepStrictEqual(s.subscriptions, ['facts', Subscription.keyOf('reports', 't1')])
      s.expect(headerMeter).toHaveText('…')
      s.expect(headerMeter).toHaveAttribute('aria-label', 'Context window')
      s.expect(headerMeter).toHaveAttribute('aria-expanded', 'false')
      s.expect(headerMeter).toHaveAttribute('aria-haspopup', 'dialog')
      s.expect(headerMeter).toHaveAttribute('aria-controls', 'context-sheet')
      s.subscription(Subscription.keyOf('reports', 't1'), ThreadContextMessage.Loaded({ threadId: 't1', report: report() }))
      s.expect(headerMeter).toHaveText('42%')
      s.expect(headerMeter).toHaveAttribute('title', '42000 of 100000 tokens')
      s.expect(headerMeter).toHaveAttribute('data-level', 'low')
      // A read of the thread the tab showed before is not this one's.
      s.subscription(Subscription.keyOf('reports', 't1'), ThreadContextMessage.Loaded({ threadId: 't0', report: report({ through: 9, percent: 7 }) }))
      s.expect(headerMeter).toHaveText('42%')
    }),
  )

  it.effect('opens the breakdown: sections, the cache and what compaction would drop; Escape closes it', () =>
    Effect.gen(function* () {
      threadHeaderChannels.of('c-sheet').publish(facts())
      const s = yield* HtmlScene.make(ThreadContextNoDeps, { panel: 'c-sheet', part: 'header' })
      s.click(headerMeter).expectHas(LoadContext.make({ threadId: 't1' }))
      s.resolve(LoadContext, ThreadContextMessage.Loaded({ threadId: 't1', report: report() }))
      s.expect(headerMeter).toHaveAttribute('aria-expanded', 'true')
      s.expect(HtmlLocator.role('dialog', { name: 'Context window' })).toExist()
      s.expect(sheet).toHaveText(/Context · build mode/u)
      s.expect(Locator.attr('id', 'context-window')).toHaveText('42k of 100k tokens · 42%')
      s.expect(Locator.attr('data-section', 'tools')).toHaveText(/tools.*30k/u)
      s.expect(Locator.attr('id', 'context-cache')).toHaveText('Frozen prefix 12k tokens · cache hit 80% over 3 calls.')
      s.expect(Locator.attr('id', 'context-compaction')).toHaveText('Compaction at 80k: would prune 2 old tool results (~1.5k).')
      s.keydown(sheet, 'Escape').expectDefaultPrevented()
      s.expect(sheet).toBeAbsent()
      s.expectHas(HtmlCommand.Focus).resolve(HtmlCommand.Focus, { found: true })
      s.click(headerMeter).resolve(LoadContext, ThreadContextMessage.Loaded({ threadId: 't1', report: report() }))
      s.click(Locator.attr('id', 'context-close'))
      s.expect(sheet).toBeAbsent()
      s.expectHas(HtmlCommand.Focus).resolve(HtmlCommand.Focus, { found: true })
    }),
  )

  it.effect('a full window reads as full, and an older answer never replaces a newer one', () =>
    Effect.gen(function* () {
      threadHeaderChannels.of('c-level').publish(facts())
      const s = yield* HtmlScene.make(ThreadContextNoDeps, { panel: 'c-level', part: 'header' })
      s.subscription(
        Subscription.keyOf('reports', 't1'),
        ThreadContextMessage.Loaded({ threadId: 't1', report: report({ through: 8, percent: 85, used: 85_000 }) }),
      )
      s.expect(headerMeter).toHaveAttribute('data-level', 'full')
      s.subscription(Subscription.keyOf('reports', 't1'), ThreadContextMessage.Loaded({ threadId: 't1', report: report({ through: 6, percent: 50 }) }))
      s.expect(headerMeter).toHaveText('85%')
      s.subscription(
        Subscription.keyOf('reports', 't1'),
        ThreadContextMessage.Loaded({ threadId: 't1', report: report({ through: 8, percent: 50, used: 50_000 }) }),
      )
      s.expect(headerMeter).toHaveAttribute('data-level', 'high')
    }),
  )
})

describe('plan mode above the composer', () => {
  it.effect('reads when the thread opens and after every finished turn', () =>
    Effect.gen(function* () {
      const s = yield* composer('c-turns')
      assert.deepStrictEqual(s.subscriptions, ['facts', Subscription.keyOf('reports', 't1'), Subscription.keyOf('turns', 't1')])
      s.expect(barMeter).toHaveText('42%')
      s.expect(Locator.attr('id', 'mode-bar')).toHaveAttribute('data-mode', 'build')
      s.subscription(Subscription.keyOf('turns', 't1'), ThreadContextMessage.Refresh())
      s.expectHas(LoadContext.make({ threadId: 't1' })).resolve(LoadContext, ThreadContextMessage.Loaded({ threadId: 't1', report: report({ through: 6 }) }))
      s.subscription('facts', ThreadContextMessage.Received({ facts: facts({ threadId: 't2' }) }))
      s.expectHas(LoadContext.make({ threadId: 't2' }))
      s.expect(barMeter).toHaveText('…')
      s.resolve(LoadContext, ThreadContextMessage.Loaded({ threadId: 't2', report: report({ through: 1, percent: 3 }) }))
      s.expect(barMeter).toHaveText('3%')
    }),
  )

  it.effect('Plan switches to plan mode; Approve plan runs the build and the panel follows its run', () =>
    Effect.gen(function* () {
      const s = yield* composer('c-plan')
      s.expect(toggle).toHaveAttribute('aria-pressed', 'false')
      s.expect(toggle).toHaveAttribute('title', 'Plan mode: read-only')
      s.expect(approve).toBeAbsent()
      s.click(toggle).expectHas(SetAgentMode.make({ threadId: 't1', mode: 'plan' }))
      s.expect(toggle).toBeDisabled()
      s.resolve(SetAgentMode, ThreadContextMessage.Loaded({ threadId: 't1', report: report({ through: 5, mode: 'plan' }) }))
      s.expect(toggle).toHaveAttribute('aria-pressed', 'true')
      s.expect(toggle).toHaveAttribute('title', 'Leave plan mode')
      s.expect(Locator.attr('id', 'mode-bar')).toHaveAttribute('data-mode', 'plan')
      s.click(approve).expectHas(ApprovePlan.make({ threadId: 't1' }))
      s.resolve(ApprovePlan, ThreadContextMessage.Approved({ runId: 'r2' }))
      s.emitted(ThreadContextEvents.StartedRun({ runId: 'r2' }))
      s.expect(toggle).toHaveAttribute('aria-pressed', 'false')
      s.expect(approve).toBeAbsent()
      s.expectHas(LoadContext.make({ threadId: 't1' })).resolve(LoadContext, ThreadContextMessage.Loaded({ threadId: 't1', report: report({ through: 7 }) }))
    }),
  )

  it.effect('a failed switch says why beside the toggle; the phone meter opens the same breakdown', () =>
    Effect.gen(function* () {
      const s = yield* composer('c-failed')
      s.click(toggle).resolve(SetAgentMode, ThreadContextMessage.Failed({ message: 'agent.mode failed: the kernel is gone.' }))
      s.expect(Locator.attr('id', 'mode-error')).toHaveText('agent.mode failed: the kernel is gone.')
      s.expect(Locator.attr('id', 'mode-error')).toHaveAttribute('role', 'alert')
      s.click(barMeter).resolve(LoadContext, ThreadContextMessage.Loaded({ threadId: 't1', report: report({ through: 9 }) }))
      s.expect(sheet).toExist()
      s.expect(barMeter).toHaveAttribute('aria-expanded', 'true')
    }),
  )

  it.effect('another tab draws its own ids', () =>
    Effect.gen(function* () {
      const s = yield* composer('c-other', report(), { scope: 'c-other' })
      s.expect(Locator.attr('id', 'plan-toggle--c-other')).toExist()
      s.expect(Locator.attr('id', 'context-meter-bar--c-other')).toHaveAttribute('aria-controls', 'context-sheet--c-other')
      s.expect(toggle).toBeAbsent()
    }),
  )
})
