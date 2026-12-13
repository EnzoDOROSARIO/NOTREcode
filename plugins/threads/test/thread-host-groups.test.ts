import { assert, describe, it } from '@effect/vitest'
import type { Thread } from '@notrecode/threads/contracts'
import { ThreadRow } from '../src/ui/thread-list-helpers.ts'

const thread = (id: string, updatedAt: number): Thread => ({
  id,
  title: id,
  project: null,
  createdBy: { id: 'owner', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

describe('thread list grouped by machine', () => {
  it('puts this machine first, then each paired server by name, newest first inside', () => {
    const groups = ThreadRow.hostGroups([thread('server:zed/t1', 9), thread('here-1', 5), thread('server:build-box/t2', 7), thread('server:zed/t3', 3)], [])
    assert.deepStrictEqual(
      groups.map(group => [group.key, group.label, group.threads.map(item => item.id)]),
      [
        ['host:', 'This machine', ['here-1']],
        ['host:build-box', 'build-box', ['server:build-box/t2']],
        ['host:zed', 'zed', ['server:zed/t1', 'server:zed/t3']],
      ],
    )
  })

  it('folds one machine without folding a project of the same name', () => {
    const groups = ThreadRow.hostGroups([thread('server:zed/t1', 9), thread('here-1', 5)], ['host:zed', 'zed'])
    assert.deepStrictEqual(
      groups.map(group => group.collapsed),
      [false, true],
    )
    assert.strictEqual(ThreadRow.hostOf('server:zed/t1'), 'zed')
    assert.strictEqual(ThreadRow.hostOf('notre://zkey/thread/t1'), '', 'a shared thread is not a paired server')
  })
})
