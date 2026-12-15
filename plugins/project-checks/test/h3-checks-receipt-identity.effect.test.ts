import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { CheckResult, CheckRun, TestFailure } from '../src/contracts.ts'
import { AskRerun, AskToFix, ChecksCardCopy, ChecksCardMessage, ChecksCardNoDeps, LoadCard, RerunChecks } from '../src/ui/results-card.ts'

/**
 * Ask to fix is a press about one failure of one receipt, so its identity is the receipt's own `id`, not the check and
 * the index alone: a Run again produces a second receipt whose quiet failures are new questions, and the answer to a
 * question about the receipt a person has already replaced must not travel into the one on screen.
 *
 * The scenes below drive the card itself; `ui.effect.test.ts` keeps the states a single receipt has, and
 * `apps/web/test/checks-card.system.test.ts` draws the card on the running app.
 */

/** One failing test, with the diff and the excerpt the reporter printed around it. */
const failure: TestFailure = {
  file: 'src/add.test.ts',
  name: 'adds',
  message: 'expected 3 to be 4',
  location: 'src/add.test.ts:7',
  diff: [
    { kind: 'expected', text: '4' },
    { kind: 'actual', text: '3' },
  ],
  excerpt: [{ line: 7, text: 'expect(add(1, 2)).toBe(4)', failing: true }],
}

const passed = (over: Partial<CheckResult> = {}): CheckResult => ({
  checkId: 'lint',
  label: 'Lint',
  status: 'passed',
  required: true,
  exitCode: 0,
  startedAt: 1_767_225_600_000,
  durationMs: 900,
  output: 'no findings\n',
  tests: null,
  ...over,
})

const failed = (over: Partial<CheckResult> = {}): CheckResult => ({
  checkId: 'test',
  label: 'Tests',
  status: 'failed',
  required: true,
  exitCode: 1,
  startedAt: 1_767_225_600_900,
  durationMs: 3_300,
  output: '\n  one line\n  two lines\n\n',
  tests: {
    reporter: 'vitest',
    files: { passed: 0, failed: 1, skipped: 0, total: 1 },
    tests: { passed: 4, failed: 1, skipped: 0, total: 5 },
    failures: [failure],
    byFile: [{ file: 'src/add.test.ts', status: 'failed', tests: 5, failed: 1, skipped: 0, durationMs: 120 }],
  },
  ...over,
})

/** A receipt: one passing check and one failing one, which is the shape the card is for. */
const receipt = (over: Partial<CheckRun> = {}): CheckRun => ({
  id: 'rc-1',
  threadId: 't-1',
  root: '/repo',
  revision: 'abc123',
  trigger: 'manual',
  by: 'root',
  startedAt: 1_767_225_600_000,
  durationMs: 4_200,
  status: 'failed',
  skipped: [],
  summary: '1/2 passed · Tests failed (exit 1)',
  results: [passed(), failed()],
  ...over,
})

const loaded = (over: Partial<CheckRun> = {}) => ChecksCardMessage.Loaded({ receipt: receipt(over) })

/** The card as the timeline mounts it: its one read at mount answered with the receipt. */
const opened = (message: typeof ChecksCardMessage.Type = loaded()) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ChecksCardNoDeps, {})

    return s.resolve(LoadCard, message)
  })

describe('Ask to fix belongs to one receipt', () => {
  it.effect('scene: receipt B’s failure is askable after A’s was sent, and A’s late settlement leaves B alone', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const sent = AskToFix.make({ key: 'rc-1:test:0', text: ChecksCardCopy.fixText(receipt(), failed(), failure) })
      s.click(Locator.attr('data-failure-action', 'ask'))
        .expectExact(sent)
        // The post stays in flight while the person runs the checks again: the receipt it was about is replaced.
        .keepPending(sent)
        // Run again while A's ask is still in flight: the new receipt replaces the one on screen.
        .click(Locator.attr('data-checks-action', 'rerun'))
        .resolve(AskRerun, ChecksCardMessage.RerunConfirmed())
        .expectExact(sent, RerunChecks.make({}))
        .resolve(RerunChecks, loaded({ id: 'rc-2' }))
        // B's own failure has never been asked about: it is a question, not a sent one inherited from A.
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toHaveText('Ask to fix')
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toBeDisabled(false)
        // A's settlement arrives late. It answers a question about a receipt nobody is looking at any more.
        .resolve(AskToFix, ChecksCardMessage.Fixed({ key: 'rc-1:test:0' }))
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toHaveText('Ask to fix')
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toBeDisabled(false)
        // So B's failure can still be asked about, under its own receipt's identity.
        .click(Locator.attr('data-failure-action', 'ask'))
        .expectExact(AskToFix.make({ key: 'rc-2:test:0', text: ChecksCardCopy.fixText(receipt({ id: 'rc-2' }), failed(), failure) }))
        // And B's own answer is the one that settles B.
        .resolve(AskToFix, ChecksCardMessage.Fixed({ key: 'rc-2:test:0' }))
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toHaveText('Sent')
    }),
  )

  it.effect('scene: within one receipt a sent failure stays Sent', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-failure-action', 'ask'))
        .expectExact(AskToFix.make({ key: 'rc-1:test:0', text: ChecksCardCopy.fixText(receipt(), failed(), failure) }))
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toHaveText('Asking…')
        .resolve(AskToFix, ChecksCardMessage.Fixed({ key: 'rc-1:test:0' }))
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toHaveText('Sent')
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toBeDisabled()
    }),
  )
})
