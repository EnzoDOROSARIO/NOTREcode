import { assert, describe, it } from '@effect/vitest'
import { MentionCompletion } from '../src/web/views/mention-composer.ts'
import { MentionRows } from '../src/web/views/mention-rows.ts'

/**
 * VISION 4.14: the thread composer's `@` offers the workspace's files, the other threads and the agents a delegation can
 * name, and picking one inserts the typed token the loop resolves (`@maocode/runtime-contracts/mention-tokens`). The rows come
 * from `fs.mentions` / `threads.list` / `agents.list`; the completion's keys, its list in the DOM and its screenshots are
 * the real browser test (`mentions.system.test.ts`), and its chunk the page's bundle budget.
 */

const mention = (kind: 'file' | 'thread' | 'agent', target: string) => ({
  key: `mention:${kind}:${target}`,
  kind,
  label: target,
  detail: kind,
  target,
})

const sources = {
  threadId: 't1',
  files: ['src/main.ts', 'README.md'],
  threads: [
    { id: 't1', title: 'here' },
    { id: 't2', title: 'the other one' },
  ],
  agents: [{ id: 'reviewer', description: 'Reviews a diff' }],
}

describe('the mentions the composer offers', () => {
  it('a bare @ offers files, then threads, then agents, and never the thread it is typed in', () => {
    const rows = MentionRows.rank({ ...sources, query: '' })
    assert.deepStrictEqual(
      rows.map(row => row.kind),
      ['file', 'file', 'thread', 'agent'],
    )
    assert.deepStrictEqual(
      rows.map(row => row.target),
      ['src/main.ts', 'README.md', 't2', 'reviewer'],
    )
    // The second line says where a path lives, so two same-named files read apart.
    assert.strictEqual(rows[0]?.detail, 'src')
  })

  it('a typed kind lists that kind only, and a target nothing matches lists nothing', () => {
    assert.deepStrictEqual(
      MentionRows.rank({ ...sources, query: 'thread:oth' }).map(row => row.kind),
      ['thread'],
    )
    assert.deepStrictEqual(
      MentionRows.rank({ ...sources, query: 'agent:rev' }).map(row => row.target),
      ['reviewer'],
    )
    assert.deepStrictEqual(MentionRows.rank({ ...sources, query: 'file:zzz' }), [])
  })

  it('a picked mention replaces what was being typed, and keeps the rest of the draft', () => {
    assert.strictEqual(MentionRows.insert({ draft: 'read @src/ma', kind: 'file', target: 'src/main.ts' }), 'read @file:src/main.ts ')
    assert.strictEqual(MentionRows.insert({ draft: '@', kind: 'agent', target: 'reviewer' }), '@agent:reviewer ')
    // A space inside a target travels escaped, so the token still ends where the mention does.
    assert.strictEqual(MentionRows.insert({ draft: '@', kind: 'file', target: 'my notes.md' }), '@file:my%20notes.md ')
  })
})

describe('the composer @ list', () => {
  it('asks for rows only while the draft ends in a mention being typed', () => {
    assert.strictEqual(MentionCompletion.asked('read @src/ma'), 'src/ma')
    assert.strictEqual(MentionCompletion.asked('@'), '')
    assert.strictEqual(MentionCompletion.asked('@agent:rev'), 'agent:rev')
    // A space after a complete token ends the mention, and text that mentions nothing asks for nothing.
    assert.strictEqual(MentionCompletion.asked('read @file:src/main.ts '), null)
    assert.strictEqual(MentionCompletion.asked('read the file'), null)
  })

  it('a read answers for the draft it started on, and a newer draft owns the list', () => {
    const answer = { query: 'sr', rows: [mention('file', 'src/main.ts')], error: '' }
    assert.deepStrictEqual(
      MentionCompletion.arrived({ draft: 'read @sr', answer })?.rows.map(row => row.target),
      ['src/main.ts'],
    )
    // The same read, after the draft moved on: it is not what the person is typing, so nothing is drawn from it.
    assert.strictEqual(MentionCompletion.arrived({ draft: 'read @srx', answer }), null)
    // A read answering `null` says the draft holds no mention to complete: the list is gone with it.
    assert.strictEqual(MentionCompletion.arrived({ draft: 'read @src ', answer: { query: null, rows: [], error: '' } }), null)
  })

  it('a source that could not be listed keeps its meaning on the list', () => {
    const answer = { query: 'sr', rows: [mention('file', 'src/main.ts')], error: 'files: unreachable' }
    const list = MentionCompletion.arrived({ draft: '@sr', answer })
    assert.strictEqual(list?.error, 'files: unreachable')
    assert.strictEqual(list?.rows.length, 1)
  })

  it('picking a row inserts its token instead of sending the message', () => {
    const list = { query: 'src', rows: [mention('file', 'src/main.ts'), mention('agent', 'reviewer')], active: 1, error: '' }
    assert.strictEqual(MentionCompletion.picked({ draft: 'read @src', list, index: 1 }), 'read @agent:reviewer ')
    assert.strictEqual(MentionCompletion.picked({ draft: 'read @src', list, index: 0 }), 'read @file:src/main.ts ')
    assert.strictEqual(MentionCompletion.picked({ draft: 'read @src', list, index: 9 }), null)
  })

  it('the arrows move the active row within the list and stop at its ends', () => {
    assert.strictEqual(MentionCompletion.moved({ active: 0, count: 2, delta: 1 }), 1)
    assert.strictEqual(MentionCompletion.moved({ active: 1, count: 2, delta: 1 }), 1)
    assert.strictEqual(MentionCompletion.moved({ active: 0, count: 2, delta: -1 }), 0)
    assert.strictEqual(MentionCompletion.moved({ active: 0, count: 0, delta: 1 }), 0)
  })
})
