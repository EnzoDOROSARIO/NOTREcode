import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { UiContribution } from '@notrecode/runtime-contracts/ui'
import { reviewPanel } from '@notrecode/reviews/ui-metadata'
import { vcsHistoryPanel } from '@notrecode/workspace-jj/ui-metadata'
import { threadLaunchers } from '../src/web/shell/thread/thread-launchers.ts'

/**
 * Owner 2026-12-07: the thread header's right edge is the home of that thread's panels (VS Code's editor title actions,
 * the council's round 1): each view a plugin declares `threadLauncher` is an icon there, opening the view on that thread.
 */
describe('the thread header’s panel icons', () => {
  it('lists the kinds that declare threadLauncher, in title order, and says which are open for this thread', () => {
    const kinds = [
      { id: 'vcs-history', title: 'VCS graph', icon: 'graph', threadLauncher: true },
      { id: 'review', title: 'Review', icon: 'diff', params: ['threadId'], threadLauncher: true },
      { id: 'usage', title: 'Usage', icon: 'chart' },
    ]
    const panels = { p1: { kind: 'review', params: { threadId: 't1' } }, p2: { kind: 'vcs-history', params: { threadId: 't2' } } }
    assert.deepStrictEqual(threadLaunchers({ kinds, panels, threadId: 't1' }), [
      { kind: 'review', title: 'Review', icon: 'diff', open: true, command: { id: 'page.panel.open', input: { kind: 'review', params: { threadId: 't1' } } } },
      {
        kind: 'vcs-history',
        title: 'VCS graph',
        icon: 'graph',
        open: false,
        command: { id: 'page.panel.open', input: { kind: 'vcs-history', params: { threadId: 't1' } } },
      },
    ])
    assert.deepStrictEqual(threadLaunchers({ kinds, panels, threadId: '' }), [], 'a new thread has no panels of its own yet')
  })

  it('is declared by the Review and the VCS graph views, and decodes as part of the contract', () => {
    assert.isTrue(reviewPanel.threadLauncher)
    assert.isTrue(vcsHistoryPanel.threadLauncher)
    assert.strictEqual(Schema.decodeUnknownResult(UiContribution)(reviewPanel)._tag, 'Success')
  })
})
