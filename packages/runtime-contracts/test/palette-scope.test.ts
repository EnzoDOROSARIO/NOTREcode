import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { UiContribution, type PaletteScope } from '../src/ui.ts'

/** A plugin's tab in the command palette: the rows it searches, the ones it lists at rest, what a pick runs. */

const threads: PaletteScope = {
  _tag: 'PaletteScope',
  plugin: 'threads',
  id: 'threads.threads',
  title: 'Threads',
  prefix: 't',
  rank: 10,
  search: { operation: 'threads.search', input: { query: '{query}', limit: '{limit}' }, list: 'hits', target: 'thread.id', label: ['{thread.title}'] },
  recent: { title: 'Recent threads', operation: 'threads.list', input: { limit: '{limit}' }, list: 'threads', target: 'id', label: ['{title}'] },
  facts: { operation: 'threads.facts', input: { threads: '{targets}' }, list: 'facts', match: 'thread' },
  state: ['{facts.state}'],
  open: { command: 'page.thread.open', input: { threadId: '{target}' } },
}

const decode = Schema.decodeUnknownResult(UiContribution)

describe('PaletteScope', () => {
  it('is a UI contribution any client decodes', () => {
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(threads), threads)
  })

  it('takes a one-letter prefix, a page command to open a row, and a search', () => {
    assert.isTrue(decode({ ...threads, prefix: 'th' })._tag === 'Failure', 'a prefix is one letter, as `t:`')
    assert.isTrue(decode({ ...threads, prefix: '>' })._tag === 'Failure', '`>` is the palette’s own commands prefix')
    assert.isTrue(decode({ ...threads, open: { command: 'thread.open', input: {} } })._tag === 'Failure', 'a row opens through a page command')
    const { search: _search, ...withoutSearch } = threads
    assert.isTrue(decode(withoutSearch)._tag === 'Failure', 'a scope searches')
    assert.isTrue(decode({ ...threads, search: { ...threads.search, label: [] } })._tag === 'Failure', 'a row has a label')
    const { recent: _recent, facts: _facts, state: _state, prefix: _prefix, ...bare } = threads
    assert.isTrue(decode(bare)._tag === 'Success', 'rows at rest, facts, a state and a prefix are optional')
  })

  it('lets a row be the answer’s text itself: a path list names no target', () => {
    const files = { ...threads, search: { operation: 'fs.mentions', input: { query: '{query}' }, list: 'paths' } }
    assert.isTrue(decode(files)._tag === 'Success')
  })
})
