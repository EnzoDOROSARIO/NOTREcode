// @vitest-environment happy-dom
import { expect, it } from '@effect/vitest'
import { LayoutModel } from '@notrecode/docklayout/ui/model'
import { Drafts } from '@notrecode/threads/web/draft-store'
import { ClosedTabs } from '../src/web/shell/closed-tabs.ts'

const closedTabs = ClosedTabs.make({ schema: LayoutModel.fields.closed, storedBytes: Drafts.storedBytes })

it('warns before reload when closed drafts exceed two MiB and retains both drafts for reopening', () => {
  const entry = (id: string) => ({ panel: { id, kind: 'thread', params: { threadId: '' } }, index: 0, group: 'g1', draftKey: 'new-tab:' + id })
  const first = entry('p1')
  const second = entry('p2')
  const draft = 'x'.repeat(1024 * 1024)
  for (const tab of [first, second]) Drafts.save({ threadId: tab.draftKey, draft, pending: [], place: null, sent: null })
  try {
    expect(closedTabs.save([first, second])).toContain('Reopen unsent drafts')
    expect(closedTabs.read()).toEqual([first])
    expect(Drafts.read(second.draftKey)?.draft.length).toBe(draft.length)
    expect(closedTabs.save([second])).toBeUndefined()
    expect(closedTabs.read()).toEqual([second])
  } finally {
    closedTabs.save([])
    for (const tab of [first, second]) Drafts.save({ threadId: tab.draftKey, draft: '', pending: [], place: null, sent: null })
  }
})
