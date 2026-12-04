import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Proposal } from '../src/contracts.ts'
import { Effect } from 'effect'
import { ApplyProposal, AskConfirm, DismissProposal, ImproveMessage, ImproveNoDeps, LoadProposals, RunReview } from '../src/ui/improve.ts'
import Island, { Improve } from '../src/ui/improve.ts'
import { improveSettingsSection } from '../src/ui-metadata.ts'

/**
 * Settings › Improve (`plans/ui-parity.md` §4.15): the open proposals with the evidence behind them and the proof that
 * decides whether they may land, Run review, and Apply / Dismiss behind their questions. Apply is the one command that
 * writes files, so the case that matters is that one click never applies: the proof is shown, then a second answer
 * runs `improve.apply` with `confirm: true`, and the row says what it changed.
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
  patch: '*** Begin Patch\n*** End Patch\n',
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
  rationale: 'A human corrected the agent after two rewrites of untouched code.',
  hits: 5,
  threads: 3,
  samples: ['No, only the cause. Do not rewrite that file.'],
  evidence: ['e3'],
  proof: null,
  patch: null,
  ...over,
})

const twoProposals = ImproveMessage.Loaded({ proposals: [proposal(), rule()] })

const row = (id: string) => Locator.attr('data-proposal', id)
/** One row's own control: both rows offer Apply and Dismiss, so a click names the row it is in. */
const inRow = (id: string, action: string) => Locator.inside(row(id), Locator.attr('data-proposal-action', action))

describe('Settings › Improve on Effect UI', () => {
  it.effect('scene: the open proposals are listed with their evidence and proof, and one click never applies', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, twoProposals)
        .expect(row('p1'))
        .toExist()
        .expect(row('p1'))
        .toHaveAttribute('data-proposal-target', 'test')
        .expect(Locator.attr('data-proposal-title', 'p1'))
        .toHaveText('Cover the retry path in fs.edit')
        .expect(Locator.attr('data-proposal-facts', 'p1'))
        .toHaveText('3 hits · 2 threads · rules')
        // The evidence is what the proposal cites: its samples, one line each, and how many events behind them.
        .expect(Locator.attr('data-proposal-samples', 'p1'))
        .toHaveText('fs.edit failed: ENOENT · fs.edit failed: ENOENT again')
        .expect(Locator.attr('data-proposal-evidence', 'p1'))
        .toHaveText('2 events cited')
        .expect(Locator.attr('data-proposal-proof-before', 'p1'))
        .toHaveText('vitest run plugins/tools-core → 1 failed')
        .expect(Locator.attr('data-proposal-proof-after', 'p1'))
        .toHaveText('vitest run plugins/tools-core → green')
        // The page dialog names what applying it touches, and a person's yes is the only thing that runs the write.
        .click(inRow('p1', 'apply'))
        .expectExact(
          AskConfirm.make({
            title: 'Apply “Cover the retry path in fs.edit”?',
            body: 'The patch is written into this working copy through fs.applyPatch: `jj diff` shows it and `jj restore <paths>` reverses it.',
            confirmLabel: 'Apply the patch',
            danger: true,
          }),
        )
        .resolve(AskConfirm, ImproveMessage.Confirmed())
        .expectExact(ApplyProposal.make({ id: 'p1' }))
        .resolve(ApplyProposal, ImproveMessage.Applied({ proposal: proposal({ status: 'applied', resolution: 'wrote two files' }) }))
        .expect(row('p1'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a proposal with no proof says so and cannot be applied, and the other one still can', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, twoProposals)
        .expect(row('p2'))
        .toExist()
        .expect(Locator.attr('data-proposal-noproof', 'p2'))
        .toHaveText('No proof: improve.apply refuses this one, so it stays tracked work.')
        .expect(Locator.attr('data-proposal-noproof', 'p1'))
        .toBeAbsent()
        .expect(Locator.attr('data-proposal-action', 'apply'))
        .toExist()
      // The row without a proof has no Apply button at all, so no driver can reach the refusal by clicking.
      assert.lengthOf(s.all(Locator.inside(Locator.attr('data-proposal', 'p2'), Locator.attr('data-proposal-action', 'apply'))), 0)
      assert.lengthOf(s.all(Locator.inside(Locator.attr('data-proposal', 'p1'), Locator.attr('data-proposal-action', 'apply'))), 1)
    }),
  )

  it.effect('scene: a confirmed apply shows what it changed and the settled row leaves the open list', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, twoProposals)
        .click(inRow('p1', 'apply'))
        .resolve(AskConfirm, ImproveMessage.Confirmed())
        .resolve(
          ApplyProposal,
          ImproveMessage.Applied({
            proposal: proposal({ status: 'applied', resolution: 'wrote plugins/tools-core/test/edit.test.ts', updatedAt: 1_766_000_500_000 }),
          }),
        )
        .expect(Locator.attr('id', 'improve-notice'))
        .toHaveText('Applied “Cover the retry path in fs.edit”. wrote plugins/tools-core/test/edit.test.ts')
        .expect(row('p1'))
        .toBeAbsent()
        .expect(row('p2'))
        .toExist()
    }),
  )

  it.effect('scene: dismiss asks why, and a blank reason never runs the command', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, twoProposals)
        .click(inRow('p1', 'dismiss'))
        .expect(Locator.attr('data-confirm', 'p1'))
        .toExist()
        // A blank reason never runs the command: the button is disabled, so a driver cannot even click it.
        .expect(Locator.attr('data-reason-confirm', 'p1'))
        .toHaveAttribute('data-disabled', '')
        .type(Locator.attr('id', 'improve-reason'), 'the sample came from one provider outage')
        .click(Locator.attr('data-reason-confirm', 'p1'))
        .expectExact(DismissProposal.make({ id: 'p1', reason: 'the sample came from one provider outage' }))
        .resolve(DismissProposal, ImproveMessage.Dismissed({ proposal: proposal({ status: 'dismissed', resolution: 'provider outage' }) }))
        .expect(Locator.attr('id', 'improve-notice'))
        .toHaveText('Dismissed “Cover the retry path in fs.edit”. Its key is proposed again only after new evidence.')
        .expect(row('p1'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Run review asks for a review, and the proposals it raises join the list', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImproveNoDeps, {})
      s.resolve(LoadProposals, twoProposals)
        .click(Locator.attr('data-action', 'review'))
        .expectExact(RunReview.make({}))
        .resolve(
          RunReview,
          ImproveMessage.Reviewed({
            proposals: [
              proposal({
                id: 'p3',
                key: 'slow:tools.grep',
                target: 'plugin-fix',
                title: 'Cache the grep walk',
                samples: ['tools.grep took 41 s'],
                evidence: ['e9'],
              }),
            ],
            warnings: ['review.maxProposals reached: 2 keys wait for the next pass'],
          }),
        )
        .expect(row('p3'))
        .toExist()
        .expect(Locator.attr('id', 'improve-notice'))
        .toHaveText('Reviewed: 1 new proposal. review.maxProposals reached: 2 keys wait for the next pass')
    }),
  )

  it.effect('scene: no open proposal says where the next one comes from, and a failed read is an alert instead', () =>
    Effect.gen(function* () {
      const empty = yield* HtmlScene.make(ImproveNoDeps, {})
      empty
        .resolve(LoadProposals, ImproveMessage.Loaded({ proposals: [] }))
        .expect(Locator.attr('id', 'improve-empty'))
        .toHaveText('No open proposal. Run review to turn recurring friction into one, or `mao ops run improve.signals` to read the friction first.')

      // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
      const failed = yield* HtmlScene.make(ImproveNoDeps, {})
      failed
        .resolve(LoadProposals, ImproveMessage.Failed({ message: 'OperationDenied: improve.proposals is not exposed by this server' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('OperationDenied: improve.proposals is not exposed by this server')
        .expect(Locator.attr('id', 'improve-empty'))
        .toBeAbsent()
    }),
  )
})

describe('Settings › Improve is the self-improve plugin’s own Settings section', () => {
  it('is listed by the plugin and drawn by its island', () => {
    assert.deepInclude(improveSettingsSection, { plugin: 'self-improve', id: 'improve', group: 'harness' })
    assert.deepStrictEqual(improveSettingsSection.source, { _tag: 'Island', module: '@maocode/self-improve/ui/improve' })
    assert.strictEqual(Island.component, Improve)
  })

  // Writing-plugins rule 7: the Settings dialog and a Settings tab are two instances; each keeps its own read.
  it.effect('two instances keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(ImproveNoDeps, {})
      const second = yield* HtmlScene.make(ImproveNoDeps, {})
      first.resolve(LoadProposals, ImproveMessage.Failed({ message: 'boom' }))
      second.resolve(LoadProposals, ImproveMessage.Loaded({ proposals: [] }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('id', 'improve-empty')).toBeAbsent()
      second.expect(Locator.attr('id', 'improve-empty')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
