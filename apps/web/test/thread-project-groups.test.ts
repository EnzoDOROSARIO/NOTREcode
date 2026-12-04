import { assert, describe, it } from '@effect/vitest'
import type { Thread } from '@maocode/threads/contracts'
import { ThreadRow } from '../src/web/views/thread-list-helpers.ts'

const thread = (id: string, project: string | null, updatedAt: number): Thread => ({
  id,
  title: id,
  project,
  createdBy: { id: 'web-dev', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

describe('thread list project groups', () => {
  it('groups threads by project, named projects first in name order and the projectless last', () => {
    const groups = ThreadRow.projectGroups(
      [thread('a', '/work/maocode', 5), thread('b', null, 9), thread('c', '/work/alpha', 7), thread('d', '/work/maocode', 3)],
      [],
    )
    assert.deepStrictEqual(
      groups.map(group => group.key),
      ['/work/alpha', '/work/maocode', ''],
    )
    assert.deepStrictEqual(
      groups.find(group => group.key === '/work/maocode')?.threads.map(item => item.id),
      ['a', 'd'],
      'a group keeps newest first',
    )
    assert.strictEqual(groups[2]?.label, 'No project')
  })

  it('a known project with no thread yet keeps its own empty group', () => {
    const groups = ThreadRow.projectGroups([thread('a', '/work/maocode', 5)], [], 'recent', ['/work/new-app', '/work/maocode'])
    assert.deepStrictEqual(
      groups.map(group => [group.key, group.threads.length]),
      [
        ['/work/maocode', 1],
        ['/work/new-app', 0],
      ],
    )
  })

  it('collapses a group without touching the others', () => {
    const threads = [thread('a', '/work/maocode', 5), thread('b', null, 9)]
    const groups = ThreadRow.projectGroups(threads, [''])
    assert.deepStrictEqual(
      groups.map(group => group.collapsed),
      [false, true],
    )
    assert.strictEqual(ThreadRow.projectLabel('/work/maocode'), 'maocode', 'a group is named by its folder')
  })

  it('names the archived toast and normalises a typed title', () => {
    assert.strictEqual(ThreadRow.archiveToast('Fix the sidebar'), 'Archived “Fix the sidebar”')
    assert.strictEqual(ThreadRow.renameTitle('  Release notes  '), 'Release notes')
    assert.isNull(ThreadRow.renameTitle('   '), 'an empty title cancels the rename')
    assert.strictEqual(ThreadRow.renameTitle('x'.repeat(250))?.length, 200)
  })
})
