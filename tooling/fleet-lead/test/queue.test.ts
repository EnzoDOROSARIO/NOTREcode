import { assert, describe, it } from '@effect/vitest'
import { FleetQueue } from '../queue.ts'

describe('the landing queue file', () => {
  it('reads one workspace per line, with its test paths', () => {
    const parsed = FleetQueue.parse('flash-2 plugins/cli-chat/test/chat.test.ts\n# a comment\n\nbeta-1\n')
    assert.deepEqual(parsed.problems, [])
    assert.deepEqual(
      parsed.entries.map(entry => [entry.workspace, ...entry.tests]),
      [['flash-2', 'plugins/cli-chat/test/chat.test.ts'], ['beta-1']],
    )
  })

  it('reports a duplicated workspace by line instead of landing the same commits twice', () => {
    const parsed = FleetQueue.parse('flash-2 x.test.ts\nflash-2 y.test.ts\n')
    assert.equal(parsed.entries.length, 1)
    assert.equal(parsed.problems.length, 1)
    assert.equal(parsed.problems[0]?.line, 2)
    assert.include(parsed.problems[0]?.reason ?? '', 'already queued')
  })

  it('reports a line whose first word cannot be a workspace name', () => {
    const parsed = FleetQueue.parse('../escape apps/x.test.ts\n')
    assert.deepEqual(parsed.entries, [])
    assert.equal(parsed.problems[0]?.line, 1)
    assert.include(parsed.problems[0]?.reason ?? '', 'not a workspace name')
  })

  it('appends to an empty queue without a leading blank line', () => {
    assert.equal(FleetQueue.enqueue('', { workspace: 'flash-2', tests: ['apps/x.test.ts'] }), 'flash-2 apps/x.test.ts\n')
    assert.equal(FleetQueue.enqueue('\n', { workspace: 'flash-2', tests: [] }), 'flash-2\n')
  })

  it('moves a re-queued workspace to the end instead of leaving two lines for it', () => {
    const text = 'alpha apps/a.test.ts\n# keep me\nbeta\n'
    const next = FleetQueue.enqueue(text, { workspace: 'alpha', tests: ['apps/b.test.ts'] })
    const parsed = FleetQueue.parse(next)
    assert.deepEqual(parsed.problems, [])
    assert.deepEqual(
      parsed.entries.map(entry => entry.workspace),
      ['beta', 'alpha'],
    )
    assert.include(next, '# keep me')
    assert.deepEqual(parsed.entries[1]?.tests, ['apps/b.test.ts'])
  })

  it('keeps the known test paths when a retry is queued without any', () => {
    const text = 'alpha apps/a.test.ts\n# keep me\nbeta\n'
    const next = FleetQueue.enqueue(text, { workspace: 'alpha', tests: [] })
    const parsed = FleetQueue.parse(next)
    assert.deepEqual(parsed.problems, [])
    assert.deepEqual(
      parsed.entries.map(entry => entry.workspace),
      ['beta', 'alpha'],
    )
    assert.include(next, '# keep me')
    assert.deepEqual(parsed.entries[1]?.tests, ['apps/a.test.ts'])
  })

  it('keeps comments and blank lines intact while the retried row moves to the tail', () => {
    const text = 'alpha apps/a.test.ts\n# keep me\n\nbeta\n'
    const next = FleetQueue.enqueue(text, { workspace: 'alpha', tests: [] })
    assert.equal(next, '# keep me\n\nbeta\nalpha apps/a.test.ts\n')
    assert.deepEqual(FleetQueue.parse(next).problems, [])
  })

  it('replaces the known paths when a retry names its own', () => {
    const text = 'alpha apps/a.test.ts apps/b.test.ts\nbeta\n'
    const parsed = FleetQueue.parse(FleetQueue.enqueue(text, { workspace: 'alpha', tests: ['apps/c.test.ts'] }))
    assert.deepEqual(
      parsed.entries.map(entry => entry.workspace),
      ['beta', 'alpha'],
    )
    assert.deepEqual(parsed.entries[1]?.tests, ['apps/c.test.ts'])
  })

  it('queues a workspace the file does not hold yet with no paths', () => {
    const text = '# queue\nalpha apps/a.test.ts\n'
    const next = FleetQueue.enqueue(text, { workspace: 'beta', tests: [] })
    assert.equal(next, '# queue\nalpha apps/a.test.ts\nbeta\n')
  })

  it('renders the line a scheduler reads back', () => {
    assert.equal(FleetQueue.render({ workspace: 'beta', tests: ['apps/a.test.ts', 'apps/b.test.ts'] }), 'beta apps/a.test.ts apps/b.test.ts')
    assert.equal(FleetQueue.render({ workspace: 'beta', tests: [] }), 'beta')
  })
})
