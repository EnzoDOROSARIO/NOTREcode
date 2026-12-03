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
  group: kind,
  icon: kind,
  label: target,
  handle: '',
  detail: kind,
  run: null,
  target,
})

const now = Date.UTC(2100, 0, 1)
const sources = {
  threadId: 't1',
  now,
  files: ['src/main.ts', 'README.md'],
  threads: [
    { id: 't1', title: 'here', project: null, updatedAt: now },
    { id: 't2', title: 'the other one', project: '/home/alex/dev/maocode', updatedAt: now - 3 * 3_600_000 },
  ],
  agents: [{ id: 'reviewer', description: 'Reviews a diff' }],
  skills: [{ name: 'release-notes', description: 'Write release notes by area.' }],
  backlog: [{ id: 'k3f9', title: 'Ship the strip', column: 'Todo' }],
}

describe('the mentions the composer offers', () => {
  it("a bare @ offers DSH's sections: skills, threads, folders and files together, agents, backlog; never the thread it is typed in", () => {
    const rows = MentionRows.rank({ ...sources, query: '' })
    assert.deepStrictEqual(
      rows.map(row => row.kind),
      ['skill', 'thread', 'folder', 'file', 'file', 'agent', 'backlog'],
    )
    assert.deepStrictEqual(
      rows.map(row => row.target),
      ['release-notes', 't2', 'src/', 'src/main.ts', 'README.md', 'reviewer', 'k3f9'],
    )
    assert.deepStrictEqual(
      rows.map(row => row.group),
      ['Skills', 'Threads and files', 'Threads and files', 'Threads and files', 'Threads and files', 'Agents', 'Backlog'],
    )
    // DSH's muted caption: a thread's project and age, a folder's name with its slash, a file's folder beside its name,
    // a backlog item's ref and column.
    assert.strictEqual(rows[1]?.detail, 'dev/maocode · 3h')
    assert.deepStrictEqual([rows[2]?.label, rows[2]?.detail], ['src/', ''])
    assert.deepStrictEqual([rows[3]?.label, rows[3]?.detail], ['main.ts', 'src'])
    assert.deepStrictEqual([rows[6]?.label, rows[6]?.handle, rows[6]?.detail], ['Ship the strip', 'b:k3f9', 'Todo'])
  })

  it("DSH's short prefixes narrow the list, and a folder target lists what it holds", () => {
    assert.deepStrictEqual(
      MentionRows.rank({ ...sources, query: 't:oth' }).map(row => row.target),
      ['t2'],
    )
    assert.deepStrictEqual(
      MentionRows.rank({ ...sources, query: 'b:ship' }).map(row => row.target),
      ['k3f9'],
    )
    assert.deepStrictEqual(
      MentionRows.rank({ ...sources, query: 'skill:rel' }).map(row => row.target),
      ['release-notes'],
    )
    const nested = { ...sources, files: ['tooling/lead/test/a.ts', 'tooling/lead/lock.ts', 'tooling/other.ts'] }
    const inside = MentionRows.rank({ ...nested, query: 'f:tooling/lead/' })
    assert.deepStrictEqual(
      inside.map(row => [row.kind, row.label]),
      [
        ['folder', 'test/'],
        ['file', 'lock.ts'],
      ],
    )
    // A folder pick steps into it: the mention stays open on the folder, with no space after it.
    assert.strictEqual(MentionRows.insert({ draft: 'see @lea', kind: 'folder', target: 'tooling/lead/' }), 'see @file:tooling/lead/')
    assert.strictEqual(MentionRows.insert({ draft: '@rel', kind: 'skill', target: 'release-notes' }), '@skill:release-notes ')
    assert.strictEqual(MentionRows.insert({ draft: 'fix @b:sh', kind: 'backlog', target: 'k3f9' }), 'fix @backlog:k3f9 ')
  })

  it('the slash menu lists This thread, Commands and MCP servers in that order, then skills; a new thread gets no thread command', () => {
    const command = (id: string, section: 'thread' | 'commands' | 'mcp', needsThread: boolean) => ({
      _tag: 'ComposerCommand' as const,
      plugin: 'p',
      id,
      slash: id,
      title: id,
      section,
      run: { _tag: 'Page' as const, command: `page.${id}`, input: {} },
      needsThread,
    })
    const commands = [
      command('mcp-servers', 'mcp', false),
      command('plan', 'commands', true),
      command('btw', 'thread', true),
      command('file', 'commands', false),
    ]
    const skills = [{ name: 'review', description: 'Reviews a diff' }]
    const rows = MentionRows.commandRows({ query: '', threadId: 't1', commands, skills })
    assert.deepStrictEqual(
      rows.map(row => [row.group, row.handle || row.label]),
      [
        ['This thread', '/btw'],
        ['Commands', '/plan'],
        ['Commands', '/file'],
        ['MCP servers', '/mcp-servers'],
        ['Skills', 'review'],
      ],
    )
    assert.deepStrictEqual(
      MentionRows.commandRows({ query: '', threadId: '', commands, skills }).map(row => row.target),
      ['file', 'mcp-servers', 'review'],
    )
    // A command leaves the draft without its `/query`; a skill writes its `/name` in front of the rest.
    assert.strictEqual(MentionRows.insert({ draft: '/pl', kind: 'command', target: 'plan' }), '')
    assert.strictEqual(MentionRows.insert({ draft: 'fix it', kind: 'slash', target: 'review' }), '/review fix it')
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
