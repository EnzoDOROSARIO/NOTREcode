import { assert, describe, it } from '@effect/vitest'
import { Visibility } from '../src/visibility.ts'

/** The three threads of the project `repo`, and the rows a person set on them. */
const project = '/work/app'
const rows = [
  { scope: 'project', key: project, level: 'team' },
  { scope: 'thread', key: 'steerable-one', level: 'steerable' },
  { scope: 'thread', key: 'private-one', level: 'private' },
] as const

describe('team visibility', () => {
  it('lets a thread’s own row win over its project, and defaults to private', () => {
    assert.strictEqual(Visibility.resolve({ thread: 'inherits', project, rows }), 'team')
    assert.strictEqual(Visibility.resolve({ thread: 'steerable-one', project, rows }), 'steerable')
    assert.strictEqual(Visibility.resolve({ thread: 'private-one', project, rows }), 'private')
    // No project row and no thread row: private, never public.
    assert.strictEqual(Visibility.resolve({ thread: 'anywhere', project: '/work/other', rows }), 'private')
    // A thread with no project still takes its own row.
    assert.strictEqual(Visibility.resolve({ thread: 'steerable-one', project: null, rows }), 'steerable')
    assert.strictEqual(Visibility.resolve({ thread: 'loose', project: null, rows }), 'private')
  })

  it('hides only private threads from a teammate', () => {
    assert.isFalse(Visibility.visible('private'))
    assert.isTrue(Visibility.visible('team'))
    assert.isTrue(Visibility.visible('steerable'))
  })

  it('grants exactly the peer operations of each level, and approving a run never rides one', () => {
    assert.deepStrictEqual(Visibility.operations('private'), [])
    assert.deepStrictEqual(Visibility.operations('team'), ['messages.list', 'messages.watch', 'team.comment', 'team.comments'])
    assert.deepStrictEqual(Visibility.operations('steerable'), ['messages.list', 'messages.watch', 'team.comment', 'team.comments', 'messages.send'])
    for (const level of ['private', 'team', 'steerable'] as const) {
      assert.notInclude(Visibility.operations(level), 'peers.thread.approve', `${level} must never let a teammate approve a run`)
      assert.notInclude(Visibility.operations(level), 'runs.approve')
    }
  })
})
