import { assert, describe, it } from '@effect/vitest'
import type { ThreadSearchHit } from '@maocode/threads/contracts'
import { shellActions } from '../src/web/shell-actions.ts'
import { Palette, type PaletteContext } from '../src/web/views/palette.ts'
import { type PaletteTool, toolFormFor } from '../src/web/views/palette-tools.ts'
import { PaletteTools } from '../src/web/views/palette-tools-body.ts'

const hit = (id: string, title: string): ThreadSearchHit => ({
  thread: {
    id,
    title,
    project: null,
    createdBy: { id: 'web-dev', kind: 'human', installation: null },
    createdAt: 1,
    updatedAt: 2,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  snippet: `${title} snippet`,
  matches: 1,
})

const context: PaletteContext = {
  threadId: 't1',
  runId: 'run-1',
  busy: true,
  pendingApproval: { runId: 'run-1', approval: 'approval-1' },
  pendingReview: null,
  heldBudgets: [],
  composerOpen: true,
  canSend: false,
  canAttach: false,
  pluginPanels: ['processes'],
  enabledPlugins: [],
  pluginsLoaded: false,
}

/** The palette's rows with the shell actions loaded, as the page has them from right after boot. */
const rowsOf = (input: Omit<Parameters<typeof Palette.rows>[0], 'actions'>) => Palette.rows({ ...input, actions: shellActions })

describe('command palette rows', () => {
  it('lists the page actions at rest, adding the pending and running ones', () => {
    const rows = rowsOf({ query: '', hits: [hit('t2', 'Other thread')], context })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      [
        'action:thread.new',
        'action:picker.open',
        'action:settings.open',
        'action:approval.approve',
        'action:approval.reject',
        'action:wake.open',
        'action:run.interrupt',
        'action:thread.holds',
        'action:shortcuts.open',
        'action:island.workspaces',
        'action:island.processes',
        'action:island.side-chat',
        'action:island.activity',
        'action:island.invite',
        'action:island.checkpoints',
        'action:island.approval-mode',
        'action:island.review',
        'action:island.portals',
        'action:island.team',
        'action:island.notification-inbox',
        'action:island.access-requests',
        'action:island.discover',
      ],
    )
    assert.deepStrictEqual(rows[0]?.action, { _tag: 'Page', name: 'thread.new', input: {} })
  })

  it('only offers Processes while its contributed panel is registered', () => {
    const labels = (pluginPanels: ReadonlyArray<string>) =>
      rowsOf({ query: 'Open Processes', hits: [], context: { ...context, pluginPanels } }).map(row => row.label)
    assert.include(labels(['processes']), 'Open Processes')
    assert.notInclude(labels([]), 'Open Processes')
    assert.include(labels(['processes']), 'Open Processes')
  })

  it('leaves out a built-in view whose plugin plugins.list reports off, and lists it before plugins.list answers', () => {
    const labels = (query: string, over: Partial<PaletteContext>) => rowsOf({ query, hits: [], context: { ...context, ...over } }).map(row => row.label)
    assert.notInclude(labels('Open Portals', { pluginsLoaded: true, enabledPlugins: [] }), 'Open Portals')
    assert.include(labels('Open Portals', { pluginsLoaded: true, enabledPlugins: ['portals'] }), 'Open Portals')
    // A slow plugins.list must not blank the palette: until it answers, every row is listed.
    assert.include(labels('Open Portals', { pluginsLoaded: false, enabledPlugins: [] }), 'Open Portals')
    assert.notInclude(labels('Settings: Memory', { pluginsLoaded: true, enabledPlugins: [] }), 'Settings: Memory')
    assert.include(labels('Settings: Memory', { pluginsLoaded: true, enabledPlugins: ['memory'] }), 'Settings: Memory')
    // A view the core always answers carries no plugin, so the switch never hides it.
    assert.include(labels('Settings: Health', { pluginsLoaded: true, enabledPlugins: [] }), 'Settings: Health')
  })

  it('lists nothing before the shell actions arrive, and every row runs a declared page action', () => {
    assert.deepStrictEqual(Palette.rows({ query: '', hits: [], context }), [])
    const names = new Set(shellActions.map(action => action.name))
    for (const row of rowsOf({ query: 'theme', hits: [], context })) {
      assert.strictEqual(row.action._tag, 'Page')
      if (row.action._tag === 'Page') assert.isTrue(names.has(row.action.name), row.action.name)
    }
  })

  it('offers sending and attaching only while the message box can take them', () => {
    const keys = (over: Partial<typeof context>, query = '') =>
      rowsOf({ query, hits: [], context: { ...context, busy: false, pendingApproval: null, ...over } }).map(row => row.key)
    assert.notInclude(keys({}), 'action:composer.send')
    assert.include(keys({ canSend: true }), 'action:composer.send')
    assert.notInclude(keys({ canAttach: true }), 'action:composer.pickfiles', 'attaching is listed for a query only')
    assert.include(keys({ canAttach: true }, 'attach'), 'action:composer.pickfiles')
    assert.notInclude(keys({ canAttach: false }, 'attach'), 'action:composer.pickfiles')
  })

  it('offers the pending review decision, the resume of each budget holding runs, and nothing on a new thread', () => {
    const rows = rowsOf({
      query: '',
      hits: [],
      context: { ...context, busy: false, pendingApproval: null, pendingReview: { reviewId: 'review-1' }, heldBudgets: [{ budgetId: 'daily', runs: 2 }] },
    })
    assert.deepStrictEqual(
      rows.slice(3).map(row => [row.key, row.label, row.action]),
      [
        ['action:review.accept', 'Accept review', { _tag: 'Page', name: 'review.accept', input: {} }],
        ['action:review.requestchanges', 'Request changes', { _tag: 'Page', name: 'review.requestchanges', input: {} }],
        ['action:review.reject', 'Reject review', { _tag: 'Page', name: 'review.reject', input: { confirm: true } }],
        ['action:budget.resume:daily', 'Resume runs held by daily', { _tag: 'Page', name: 'budget.resume', input: { budgetId: 'daily' } }],
        ['action:wake.open', 'Wake me when…', { _tag: 'Page', name: 'wake.open', input: {} }],
        ['action:thread.holds', 'Archive holds', { _tag: 'Page', name: 'thread.holds', input: {} }],
        ['action:shortcuts.open', 'Keyboard shortcuts', { _tag: 'Page', name: 'shortcuts.open', input: {} }],
        ['action:island.workspaces', 'Open Workspaces', { _tag: 'Page', name: 'island.workspaces', input: {} }],
        ['action:island.processes', 'Open Processes', { _tag: 'Page', name: 'island.processes', input: {} }],
        ['action:island.side-chat', 'Ask in a side chat', { _tag: 'Page', name: 'island.side-chat', input: {} }],
        ['action:island.activity', 'Open Activity', { _tag: 'Page', name: 'island.activity', input: {} }],
        ['action:island.invite', 'Invite people to this thread', { _tag: 'Page', name: 'island.invite', input: {} }],
        ['action:island.checkpoints', 'Open Checkpoints', { _tag: 'Page', name: 'island.checkpoints', input: {} }],
        ['action:island.approval-mode', 'Open Approval mode', { _tag: 'Page', name: 'island.approval-mode', input: {} }],
        ['action:island.review', 'Open Review', { _tag: 'Page', name: 'island.review', input: {} }],
        ['action:island.portals', 'Open Portals', { _tag: 'Page', name: 'island.portals', input: {} }],
        ['action:island.team', 'Open Team', { _tag: 'Page', name: 'island.team', input: {} }],
        ['action:island.notification-inbox', 'Open Notifications', { _tag: 'Page', name: 'island.notification-inbox', input: {} }],
        ['action:island.access-requests', 'Open Access requests', { _tag: 'Page', name: 'island.access-requests', input: {} }],
        ['action:island.discover', 'Open Discover', { _tag: 'Page', name: 'island.discover', input: {} }],
      ],
    )
    // No thread, nothing to wake on: the wake row is gone, whatever else the query's fuzzy match reaches.
    assert.notInclude(
      rowsOf({ query: 'wake', hits: [], context: { ...context, threadId: '' } }).map(row => row.key),
      'action:wake.open',
    )
  })

  it('leaves out approval and interrupt when no run waits on them', () => {
    const rows = rowsOf({ query: '', hits: [], context: { ...context, busy: false, pendingApproval: null } })
    assert.notInclude(
      rows.map(row => row.key),
      'action:approval.approve',
    )
    assert.notInclude(
      rows.map(row => row.key),
      'action:run.interrupt',
    )
  })

  it('fuzzy-filters actions by label or keyword', () => {
    const rows = rowsOf({ query: 'stop', hits: [], context })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      // A subsequence match: "noTificatiOns … Panel" is the weaker row, after the word-start hit.
      ['action:run.interrupt', 'action:island.notification-inbox'],
    )
    const settings = rowsOf({ query: 'sett', hits: [], context })
    assert.deepStrictEqual(
      settings.map(row => row.key),
      [
        'action:settings.open',
        'action:settings.tab',
        'action:island.health',
        'action:island.backup',
        'action:island.members',
        'action:island.skills',
        'action:island.memory',
        'action:island.session',
        'action:island.instructions',
        'action:island.models',
        'action:island.mcp-servers',
        'action:island.sessions',
        'action:island.past-sessions',
        'action:island.triggers',
        'action:island.improve',
        // Its description names a place panels open, so the query's subsequence match reaches it too.
        'action:island.side-chat',
        'action:island.access-requests',
      ],
    )
    // A registered Settings island is listed for a query naming it, and never at rest: the strip has enough tabs.
    assert.deepStrictEqual(
      rowsOf({ query: 'skills', hits: [], context }).map(row => [row.key, row.label]),
      [['action:island.skills', 'Settings: Skills']],
    )
    assert.deepStrictEqual(
      rowsOf({ query: 'memory', hits: [], context }).map(row => row.key),
      ['action:island.memory'],
    )
    assert.deepStrictEqual(rowsOf({ query: 'dark', hits: [], context }).map(row => row.key)[0], 'action:theme.choose:dark')
  })

  it('lists threads from threads.search only while there is a query', () => {
    const rows = rowsOf({ query: 'other', hits: [hit('t2', 'Other thread')], context: { ...context, composerOpen: false } })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      ['thread:t2'],
    )
    assert.deepStrictEqual(rows[0]?.action, { _tag: 'Page', name: 'thread.open', input: { threadId: 't2', title: 'Other thread' } })
    assert.deepStrictEqual(
      Palette.rows({ query: '', hits: [hit('t2', 'Other thread')], context }).filter(row => row.key.startsWith('thread:')),
      [],
    )
  })

  it('wraps the highlight through every row', () => {
    const rows = rowsOf({ query: '', hits: [], context: { ...context, busy: false, pendingApproval: null } })
    assert.strictEqual(Palette.nextKey(rows, '', 1), 'action:thread.new')
    assert.strictEqual(Palette.nextKey(rows, 'action:thread.new', 1), 'action:picker.open')
    assert.strictEqual(Palette.nextKey(rows, 'action:wake.open', 1), 'action:thread.holds')
    assert.strictEqual(Palette.nextKey(rows, 'action:thread.holds', 1), 'action:shortcuts.open')
    assert.strictEqual(Palette.nextKey(rows, 'action:shortcuts.open', 1), 'action:island.workspaces')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.workspaces', 1), 'action:island.processes')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.processes', 1), 'action:island.side-chat')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.side-chat', 1), 'action:island.activity')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.activity', 1), 'action:island.invite')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.invite', 1), 'action:island.checkpoints')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.checkpoints', 1), 'action:island.approval-mode')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.approval-mode', 1), 'action:island.review')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.review', 1), 'action:island.portals')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.portals', 1), 'action:island.team')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.team', 1), 'action:island.notification-inbox')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.notification-inbox', 1), 'action:island.access-requests')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.access-requests', 1), 'action:island.discover')
    assert.strictEqual(Palette.nextKey(rows, 'action:island.discover', 1), 'action:thread.new')
    assert.strictEqual(Palette.nextKey(rows, 'action:thread.new', -1), 'action:island.discover')
  })
})

const tool = (operation: string, inputSchema: PaletteTool['inputSchema'], extra: Partial<PaletteTool> = {}): PaletteTool => ({
  operation,
  kind: 'mutation',
  description: `${operation} does it.`,
  readOnly: false,
  destructive: false,
  inputSchema,
  outputSchema: {},
  ...extra,
})

describe('generated palette actions', () => {
  const tools = [
    tool('notes.add', {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string' },
        limit: { type: 'integer' },
        tags: { type: 'array', items: { type: 'string' } },
        due: { type: 'object', properties: { day: { type: 'integer' } } },
        extra: {},
        pinned: { type: 'boolean' },
      },
    }),
    tool('notes.remove', { type: 'object', required: ['id', 'confirm'], properties: { id: { type: 'string' }, confirm: { type: 'boolean', enum: [true] } } }),
  ]

  it('every exposed operation is a row once there is a query, after the curated actions and before the threads', () => {
    const rows = rowsOf({ query: 'new', hits: [hit('t9', 'new ideas')], context, tools })
    assert.deepStrictEqual(
      rows.filter(row => !row.key.startsWith('action:')).map(row => row.key),
      ['thread:t9'],
    )
    const notes = rowsOf({ query: 'notes', hits: [hit('t9', 'notes')], context, tools })
    // Curated actions the query happens to match stay first.
    const firstTool = notes.findIndex(row => row.key.startsWith('tool:'))
    assert.isTrue(notes.slice(0, firstTool).every(row => row.key.startsWith('action:')))
    assert.deepStrictEqual(
      notes.slice(firstTool).map(row => row.key),
      ['tool:notes.add', 'tool:notes.remove', 'thread:t9'],
    )
    assert.deepStrictEqual(notes[firstTool]?.action, { _tag: 'OpenTool', operation: 'notes.add' })
    assert.notInclude(
      rowsOf({ query: '', hits: [], context, tools }).map(row => row.key),
      'tool:notes.add',
    )
  })

  it('lists the operations a query names, not every operation whose text spells it out letter by letter', () => {
    const catalogue = [
      tool('usage.report', {}, { title: 'Usage: Report', description: 'Reports token usage for a window.' }),
      tool('runs.storage', {}, { title: 'Runs: Storage', description: 'Storage per run.' }),
      tool('reviews.requestChanges', {}, { title: 'Reviews: Request Changes', description: 'Sends a review back.' }),
      tool('accounts.quota', {}, { title: 'Accounts: Quota', description: 'The plan quota and the usage it counts.' }),
    ]
    const operations = (query: string, threadId = 't1') =>
      rowsOf({ query, hits: [], context: { ...context, threadId }, tools: catalogue })
        .filter(row => row.key.startsWith('tool:'))
        .map(row => row.key)
    // "usage" is Usage: Report; the other three only spell u-s-a-g-e out across their labels.
    assert.deepStrictEqual(operations('usage'), ['tool:usage.report'])
    // A description is a fallback for a word no label starts, not a way in for every row.
    assert.deepStrictEqual(operations('window'), ['tool:usage.report'])
    // An exact dotted id stays searchable, and two words still select by label.
    assert.deepStrictEqual(operations('reviews.requestChanges'), ['tool:reviews.requestChanges'])
    assert.deepStrictEqual(operations('usage report'), ['tool:usage.report'])
    assert.deepStrictEqual(operations('quota'), ['tool:accounts.quota'])
  })

  it('prefers thread actions for a focused thread, but keeps explicit operation ids searchable', () => {
    const rename = [
      tool('code.rename', {}, { title: 'Rename symbol', description: 'Rename a symbol. Runs only when the user asked.' }),
      tool('threads.rename', {}, { description: 'Rename a thread. Runs only when the user asked for it.' }),
    ]
    const operations = (query: string, threadId = 't1') =>
      rowsOf({ query, hits: [], context: { ...context, threadId }, tools: rename }).filter(row => row.key.startsWith('tool:'))
    assert.deepInclude(operations('rename')[0], { key: 'tool:threads.rename', label: 'Threads: Rename', description: 'Rename a thread.' })
    assert.deepInclude(operations('code rename')[0], { key: 'tool:code.rename', label: 'Rename symbol', description: 'Rename a symbol.' })
    assert.strictEqual(operations('rename', '')[0]?.key, 'tool:code.rename')
    assert.strictEqual(operations('symbol')[0]?.key, 'tool:code.rename')
  })

  it('a filled form becomes the input its schema expects: numbers, lists, nested keys, JSON, booleans; empty fields are left out', () => {
    const add = tools[0]
    assert.isDefined(add)
    if (add === undefined) return
    const form = { ...toolFormFor('notes.add'), values: { text: 'hi', limit: '3', tags: 'a, b', 'due.day': '4', extra: '{"x":1}', pinned: 'true', unused: '' } }
    assert.deepStrictEqual(PaletteTools.inputOf(add, form), {
      input: { text: 'hi', limit: 3, tags: ['a', 'b'], due: { day: 4 }, extra: { x: 1 }, pinned: true },
    })
    assert.deepStrictEqual(PaletteTools.inputOf(add, toolFormFor('notes.add')), { error: 'fill in text' })
    assert.deepStrictEqual(PaletteTools.inputOf(add, { ...form, values: { text: 'hi', limit: '1.5' } }), { error: 'limit needs an integer' })
    assert.deepStrictEqual(PaletteTools.inputOf(add, { ...form, values: { text: 'hi', extra: '{' } }), { error: 'extra is not JSON' })
  })

  it('a destructive action runs only once confirmed, and the confirmation sets the opt-in field', () => {
    const remove = tools[1]
    assert.isDefined(remove)
    if (remove === undefined) return
    assert.isTrue(PaletteTools.isDestructive(remove))
    const form = { ...toolFormFor('notes.remove'), values: { id: 'n1' } }
    assert.include(Object.values(PaletteTools.inputOf(remove, form)).join(''), 'confirm first')
    assert.deepStrictEqual(PaletteTools.inputOf(remove, { ...form, confirmed: true }), { input: { id: 'n1', confirm: true } })
  })
})
