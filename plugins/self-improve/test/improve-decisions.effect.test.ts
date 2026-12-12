import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import type { Proposal } from '../src/contracts.ts'
import { Effect } from 'effect'
import { ApplyProposal, DismissProposal, ImproveMessage, ImproveNoDeps, LoadProposals, RunReview, StartThread, threadTask } from '../src/ui/improve.ts'

/**
 * Settings › Improve after the r85 forms round (owner: "no weird dialog", "no idea what to do with these results"): a
 * finding is a decision row. One primary, Fix with an agent, starts a thread that carries the evidence and opens it; a
 * finding that carries a patch also shows the patch inline and writes it on one click, never behind a dialog. Dismiss
 * asks its reason inline, and the notice keeps the way back.
 *
 * The section's Commands are streams (`mode: 'switch'`), so these tests drive them the way the scene does: press, then
 * resolve the running command with the message its answer maps to.
 */

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: 'p1',
  key: 'failure:fs.edit:EditError',
  target: 'test',
  title: 'Cover the retry path in fs.edit',
  rationale: 'Three threads hit the same EditError and every one retried by hand.',
  hits: 3,
  threads: 2,
  samples: ['fs.edit failed: ENOENT', 'fs.edit failed: ENOENT again'],
  evidence: ['e1', 'e2'],
  proof: { before: 'vitest run plugins/tools-core → 1 failed', after: 'vitest run plugins/tools-core → green' },
  patch: '*** Begin Patch\n*** Update File: plugins/tools-core/test/edit.test.ts\n*** End Patch\n',
  source: 'rules',
  model: null,
  status: 'open',
  resolution: null,
  createdAt: 1_766_000_000_000,
  updatedAt: 1_766_000_000_000,
  ...over,
})

const rule = (over: Partial<Proposal> = {}): Proposal => ({
  ...proposal(),
  id: 'p2',
  key: 'correction:messages.send:unwanted-change',
  target: 'agents-md',
  title: 'Amend the smallest-diff rule',
  samples: ['No, only the cause. Do not rewrite that file.'],
  evidence: ['e3'],
  proof: null,
  patch: null,
  ...over,
})

const loaded = ImproveMessage.Loaded({ proposals: [proposal(), rule()] })

const row = (id: string) => Locator.attr('data-proposal', id)
const inRow = (id: string, attr: string, value: string) => Locator.inside(row(id), Locator.attr(attr, value))

describe('Settings › Improve, a finding is a decision row', () => {
  it.effect('a finding shows its title, one example and its count; the rest waits behind Show all', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, loaded)
        .expect(Locator.attr('data-proposal-title', 'p1'))
        .toHaveText('Cover the retry path in fs.edit')
        // The target reads as words after the title, never as a TEST badge in front of it.
        .expect(Locator.attr('data-proposal-target', 'p1'))
        .toHaveText('Test')
        // The quote, then how many more the finding holds: two neighbours in one wrapping line.
        .expect(Locator.attr('data-proposal-example', 'p1'))
        .toHaveText('“fs.edit failed: ENOENT”')
        .expect(Locator.attr('data-proposal-more', 'p1'))
        .toHaveText('1 more')
        // One quote shown, the other two counted: "2 more" is the way in, and it sits with the quote it hides.
        .expect(Locator.attr('data-proposal-more', 'p1'))
        .toHaveText('1 more')
        .expect(Locator.attr('data-proposal-facts', 'p1'))
        .toHaveText('3 hits · 2 threads · rules')
        .expect(Locator.attr('data-proposal-evidence', 'p1'))
        .toBeAbsent()
        // The rationale, the other quotes and the proof are behind one disclosure.
        .click(Locator.attr('data-proposal-more', 'p1'))
        .expect(Locator.attr('data-proposal-evidence', 'p1'))
        .toExist()
        .expect(Locator.attr('data-proposal-proof-after', 'p1'))
        .toHaveText('vitest run plugins/tools-core → green')
        .expect(Locator.attr('data-proposal-more', 'p1'))
        .toHaveText('Hide')
    }),
  )

  it.effect('Fix with an agent starts a thread whose task carries the evidence, and the row then opens it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      const first = proposal()
      s.resolve(LoadProposals, loaded)
        .click(inRow('p1', 'data-proposal-action', 'fix'))
        .expectExact(StartThread.make({ id: 'p1', title: first.title, prompt: threadTask(first) }))
        .resolve(StartThread, ImproveMessage.ThreadStarted({ id: 'p1', thread: 't-9', title: first.title }))
        .expect(Locator.attr('data-proposal-state', 'p1'))
        .toHaveText('Thread startedOpen')
        // A started finding keeps no second button: the work is in that thread now.
        .expect(inRow('p1', 'data-proposal-action', 'fix'))
        .toBeAbsent()
        .expect(inRow('p1', 'data-proposal-action', 'dismiss'))
        .toBeAbsent()
      // Opening it is the page's own thread.open, the command the palette runs.
      s.click(Locator.inside(row('p1'), Locator.attr('data-proposal-thread', 'open'))).emitted(
        IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 't-9', title: first.title } }),
      )
    }),
  )

  it.effect('a start that failed says why and keeps its button', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, loaded)
        .click(inRow('p2', 'data-proposal-action', 'fix'))
        .resolve(StartThread, ImproveMessage.ThreadFailed({ id: 'p2', message: 'threads.create is not exposed by this server' }))
        .expect(Locator.attr('data-proposal-state', 'p2'))
        .toHaveText('threads.create is not exposed by this server')
        .expect(inRow('p2', 'data-proposal-action', 'fix'))
        .toExist()
    }),
  )

  // The proof page (`?improve-states`) was tried and dropped: no rule-made finding carries a patch, so the fold is proven
  // here and nowhere captures it live.
  it.effect('a patch folds out in the row and the second click writes it; a finding without one has no Apply', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, loaded).expect(row('p1')).toExist()
      assert.lengthOf(s.all(inRow('p2', 'data-proposal-action', 'apply')), 0)
      assert.lengthOf(s.all(inRow('p1', 'data-proposal-action', 'apply')), 1)
      s.click(inRow('p1', 'data-proposal-action', 'apply'))
        .expect(Locator.attr('data-proposal-patch', 'p1'))
        .toExist()
      // The code block keeps the diff's own line breaks; the fold's prose is readable text beside it.
      s.expect(Locator.attr('data-proposal-diff', 'p1')).toExist()
      s.expect(inRow('p1', 'data-proposal-action', 'apply-confirm')).toHaveText('Write these files')
      s.click(inRow('p1', 'data-proposal-action', 'apply-confirm'))
        .expectExact(ApplyProposal.make({ id: 'p1' }))
        .resolve(ApplyProposal, ImproveMessage.Applied({ proposal: proposal({ status: 'applied', resolution: 'wrote 1 file' }) }))
        .expect(row('p1'))
        .toBeAbsent()
    }),
  )

  it.effect('Dismiss offers its reasons inline, one click stores the reason, and Undo reads the list again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, loaded)
        .click(inRow('p2', 'data-proposal-action', 'dismiss'))
        .expect(Locator.attr('data-dismiss-menu', 'p2'))
        .toExist()
        .expect(inRow('p2', 'data-dismiss-reason', 'not-real'))
        .toHaveText('Not a real problem')
        .click(inRow('p2', 'data-dismiss-reason', 'not-real'))
        .expectExact(DismissProposal.make({ id: 'p2', reason: 'Not a real problem' }))
        .resolve(DismissProposal, ImproveMessage.Dismissed({ proposal: rule({ status: 'dismissed', resolution: 'Not a real problem' }) }))
        .expect(Locator.attr('id', 'improve-notice'))
        .toHaveText('Dismissed “Amend the smallest-diff rule”: Not a real problem.Undo')
        .click(Locator.attr('data-undo', 'last'))
        .expectExact(LoadProposals.make({}))
        .resolve(LoadProposals, loaded)
        .expect(row('p2'))
        .toExist()
    }),
  )

  it.effect('Run review with nothing new says so, and what it could not do rides the same line', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, loaded)
        .click(Locator.attr('data-action', 'review'))
        .expectExact(RunReview.make({}))
        .resolve(RunReview, ImproveMessage.Reviewed({ proposals: [], warnings: ['review.maxProposals reached: 2 keys wait for the next pass'] }))
        .expect(Locator.attr('id', 'improve-notice'))
        .toHaveText('No new finding. review.maxProposals reached: 2 keys wait for the next pass')
    }),
  )

  it.effect('the question for an agent is asked on the page, and it starts a thread too', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, loaded).click(Locator.attr('data-action', 'ask')).expect(Locator.attr('id', 'improve-ask')).toExist()
      // The question lives on the page: the section never opens a page dialog.
      assert.lengthOf(s.all(HtmlLocator.role('dialog')), 0)
      s.type(Locator.attr('id', 'improve-ask-input'), 'Which finding matters most, and why?')
        .click(Locator.attr('data-action', 'ask-send'))
        .expectExact(StartThread.make({ id: 'ask', title: 'Which finding matters most, and why?', prompt: 'Which finding matters most, and why?' }))
        .resolve(StartThread, ImproveMessage.ThreadStarted({ id: 'ask', thread: 't-10', title: 'Which finding matters most, and why?' }))
        .emitted(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 't-10', title: 'Which finding matters most, and why?' } }))
        .expect(Locator.attr('id', 'improve-ask'))
        .toBeAbsent()
    }),
  )
})
