import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import type { DelegationResults } from '../src/contracts.ts'
import { resultsNoticeItem } from '../src/ui-metadata.ts'
import resultsNoticeIsland, { ReadResults, ResultsNotice, ResultsNoticeMessage, ResultsNoticeNoDeps } from '../src/ui/results-notice.ts'

/**
 * DSH's "Subagent run completed 22:04" (owner round 11, r11-img4), the delegation plugin's `timeline.part` item: the
 * report a coordinator gets, one quiet row per child; open, the child's closing message and Open thread.
 */

const at = new Date(2026, 11, 3, 22, 4).getTime()
const clock = new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

const results = (children: DelegationResults['children'], resumed: DelegationResults['resumed'] = []): DelegationResults => ({ children, resumed })
const parser = { threadId: 'child-1', runId: 'run-1', title: 'Parser', state: 'completed', text: '## SHOWCASE\n1. Parser done' }

const loaded = (value: DelegationResults) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ResultsNoticeNoDeps, {})
    s.expectHas(ReadResults.make()).resolve(ReadResults, ResultsNoticeMessage.Loaded({ results: value, at, now: at }))
    return s
  })

describe('the notice of a subagent report', () => {
  it.effect('its slot item draws the delegation.results part, and the module is the provided component', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(resultsNoticeItem, {
        _tag: 'SlotItem',
        plugin: 'delegation',
        slot: 'timeline.part:delegation.results',
        id: 'delegation.results',
        title: 'Subagent results',
        source: { _tag: 'Island', module: '@maocode/delegation/ui/results-notice' },
      })
      assert.strictEqual(resultsNoticeIsland.component, ResultsNotice)
      assert.strictEqual(resultsNoticeIsland.events, IslandEvents)
    }),
  )

  it.effect('reads "Subagent run completed 22:04" closed; open, the closing message as written and Open thread', () =>
    Effect.gen(function* () {
      const s = yield* loaded(results([parser]))
      const head = Locator.attr('data-part', 'subagent-result')
      s.expect(head).toHaveText(`Subagent run completed${clock}`)
      s.expect(head).toHaveAttribute('aria-expanded', 'false')
      s.expect(Locator.attr('data-part', 'subagent-result-text')).toBeAbsent()
      s.click(head)
      s.expect(head).toHaveAttribute('aria-expanded', 'true')
      s.expect(Locator.attr('data-part', 'subagent-result-text')).toHaveText('## SHOWCASE 1. Parser done')
      s.click(Locator.attr('data-part', 'subagent-result-open')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-1' } }))
      s.click(head)
      s.expect(Locator.attr('data-part', 'subagent-result-text')).toBeAbsent()
    }),
  )

  it.effect('a failed and a stopped child say so in DSH’s words, each named in a report of several', () =>
    Effect.gen(function* () {
      const s = yield* loaded(
        results(
          [
            { ...parser, runId: 'run-2', title: 'Lexer', state: 'failed', text: '' },
            { ...parser, runId: 'run-3', title: 'Printer', state: 'cancelled' },
          ],
          [{ threadId: 'child-4', title: 'Docs' }],
        ),
      )
      s.expect(Locator.attr('data-state', 'failed')).toHaveText(`Subagent run failedLexer${clock}`)
      s.expect(Locator.attr('data-state', 'cancelled')).toHaveText(`Subagent run stoppedPrinter${clock}`)
      s.expect(Locator.attr('data-part', 'subagent-resumed')).toHaveText('Subagent handed its task back, resumedDocsOpen thread')
      s.click(Locator.attr('data-state', 'failed'))
      s.expect(Locator.attr('data-part', 'subagent-result-text')).toHaveText('It ended without a closing message.')
    }),
  )

  it.effect('a part it cannot read says where the results are instead', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ResultsNoticeNoDeps, {})
      s.expectHas(ReadResults.make()).resolve(ReadResults, ResultsNoticeMessage.Failed({ message: 'This report of the subagents could not be read.' }))
      s.expect(Locator.attr('role', 'alert')).toHaveText('This report of the subagents could not be read.')
    }),
  )
})
