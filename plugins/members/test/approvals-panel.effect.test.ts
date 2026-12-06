// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { AskApprovals, ApprovalsMessage, approvalsComponent, LoadApprovals, SetApprovals } from '../src/ui/approvals.ts'
import { threadApprovalsPanel } from '../src/ui-metadata.ts'

/**
 * Who needs approval, in the thread's own settings (owner round 40 council, D39): the policy moved out of Share into a
 * thread panel of its own, the thread menu's place for a conversation's settings, and its default is approval required
 * for everyone but the owner. A manager picks it; letting everyone's agents run unasked asks first; anyone else reads it.
 */

const access = (rights: ReadonlyArray<'read' | 'manage'>, approvals: 'everyone' | 'by-role' | 'nobody' = 'everyone') => ({
  thread: 't1',
  org: null,
  visibility: 'shared' as const,
  approvals,
  createdBy: 'local',
  rights: [...rights],
  enforced: true,
  grants: [],
})

describe('Who needs approval', () => {
  it('is a thread panel, so the thread menu lists it beside the thread’s other settings', () => {
    assert.strictEqual(threadApprovalsPanel._tag, 'PanelKind')
    assert.deepStrictEqual(threadApprovalsPanel.params, ['threadId'])
  })

  it.effect('a manager sees the default, everyone but the owner, and picks another; Nobody asks first', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(approvalsComponent, {})
      s.expectHas(LoadApprovals.make())
      s.resolve(LoadApprovals, ApprovalsMessage.Loaded({ access: access(['read', 'manage']) }))
      s.expect(Locator.attr('data-approvals-choice', 'everyone')).toHaveAttribute('aria-pressed', 'true')
      s.expect(Locator.attr('data-approvals-choice', 'everyone')).toHaveText(/Everyone but the owner/)
      s.click(Locator.attr('data-approvals-choice', 'by-role'))
      s.expectHas(SetApprovals.make({ thread: 't1', policy: 'by-role' }))
      s.resolve(SetApprovals, ApprovalsMessage.Loaded({ access: access(['read', 'manage'], 'by-role') }))
      s.expect(Locator.attr('data-approvals-choice', 'by-role')).toHaveAttribute('aria-pressed', 'true')
      s.click(Locator.attr('data-approvals-choice', 'nobody'))
      s.expectHas(AskApprovals.make())
      s.resolve(AskApprovals, ApprovalsMessage.Confirmed())
      s.expectHas(SetApprovals.make({ thread: 't1', policy: 'nobody' }))
      s.resolve(SetApprovals, ApprovalsMessage.Loaded({ access: access(['read', 'manage'], 'nobody') }))
      s.expect(Locator.attr('data-approvals-choice', 'nobody')).toHaveAttribute('aria-pressed', 'true')
    }),
  )

  it.effect('someone who may not manage the thread reads the policy and gets no control', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(approvalsComponent, {})
      s.resolve(LoadApprovals, ApprovalsMessage.Loaded({ access: access(['read']) }))
      s.expect(Locator.attr('data-approvals-choice', 'everyone')).toBeAbsent()
      s.expect(Locator.attr('data-approvals', 'read-only')).toHaveText(/Everyone but the owner/)
    }),
  )
})
