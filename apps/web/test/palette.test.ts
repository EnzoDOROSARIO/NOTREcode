import { assert, describe, it } from '@effect/vitest'
import type { PaletteScope } from '@maocode/runtime-contracts/ui'
import { landCommand } from '@maocode/workspace-jj/ui-metadata'
import { pageActions, shellActions } from '../src/web/shell-actions.ts'
import { pageRegistry } from '../src/web/shell/page-registry.ts'
import type { PaletteContext } from '../src/web/views/palette.ts'
import { commandsOnly, PaletteRows, type ScopedRows } from '../src/web/views/palette-rows.ts'
import { ToolCatalog } from '../src/web/views/palette-tool-catalog.ts'
import type { PaletteTool } from '../src/web/views/palette-tools.ts'
import { PaletteTools } from '../src/web/views/palette-tools-body.ts'

/** A plugin's palette tab, as the threads plugin contributes it: recent threads at rest, a search for a query. */
const threadsScope: PaletteScope = {
  _tag: 'PaletteScope',
  plugin: 'threads',
  id: 'threads.threads',
  title: 'Threads',
  prefix: 't',
  rank: 10,
  search: { operation: 'threads.search', input: { query: '{query}' }, list: 'hits', target: 'thread.id', label: ['{thread.title}'] },
  recent: { title: 'Recent threads', operation: 'threads.list', input: {}, list: 'threads', target: 'id', label: ['{title}'] },
  open: { command: 'page.thread.open', input: { threadId: '{target}' } },
}

/** What the scopes' read answered: one thread row, in the given state. */
const threadRow = (id: string, title: string, state = 'idle'): ScopedRows => ({
  scopes: [threadsScope],
  rows: { [threadsScope.id]: [{ target: id, label: title, detail: `${state} · 4h`, state }] },
})

const context: PaletteContext = {
  threadId: 't1',
  runId: 'run-1',
  busy: true,
  runFailed: false,
  pendingApproval: { runId: 'run-1', approval: 'approval-1' },
  pendingReview: null,
  composerOpen: true,
  canSend: false,
  canAttach: false,
  enabledPlugins: [],
  pluginsLoaded: false,
}

/** The palette's rows with the shell actions loaded, as the page has them from right after boot. */
const rowsOf = (input: Omit<Parameters<typeof PaletteRows.rows>[0], 'actions'>) => PaletteRows.rows({ ...input, actions: shellActions })

describe('command palette rows', () => {
  it('lists the page actions at rest, adding the pending and running ones', () => {
    const rows = rowsOf({ query: '', scoped: threadRow('t2', 'Other thread'), context })
    // Linear's order: what the focused thread can do now, then DSH's recent threads, then the other actions.
    assert.deepStrictEqual(
      rows.map(row => [row.group, row.key]),
      [
        ['This thread', 'action:approval.approve'],
        ['This thread', 'action:approval.reject'],
        ['This thread', 'action:run.interrupt'],
        ['Recent threads', 'scope:threads.threads:t2'],
        ['Actions', 'action:thread.new'],
        ['Actions', 'action:picker.open'],
        ['Actions', 'action:picker.effort:page'],
        ['Actions', 'action:settings.open'],
        ['Actions', 'action:thread.width:page'],
        ['Actions', 'action:theme.choose:page'],
        ['Actions', 'action:thread.holds'],
        ['Actions', 'action:shortcuts.open'],
        ['Actions', 'action:island.discover'],
      ],
    )
    assert.deepStrictEqual(rows[4]?.action, { _tag: 'Page', name: 'thread.new', input: {} })
  })

  it('only offers Processes while its contributed panel is registered, from the generic opener', () => {
    const labels = () => PaletteRows.rows({ query: 'Open Processes', context, actions: pageActions() }).map(row => row.label)
    assert.notInclude(labels(), 'Open Processes')
    const remove = pageRegistry.registerKind({ id: 'processes', title: 'Processes', plugin: 'processes', multiple: false })
    try {
      assert.include(labels(), 'Open Processes')
    } finally {
      remove()
    }
    assert.notInclude(labels(), 'Open Processes')
  })

  it('lists a This thread row for a query only when the query’s words start its own (owner round 28 #8)', () => {
    const groupsOf = (query: string) =>
      PaletteRows.rows({ query, context, actions: pageActions() }).flatMap(row => (row.group === 'This thread' ? [row.label] : []))
    const remove = pageRegistry.registerPageCommand(landCommand)
    try {
      assert.include(groupsOf(''), 'Land this thread into its base', 'at rest the thread’s commands lead')
      // "settings" spells s…e…t…t…i…n…g…s across "this thread into its … integrate … ship": letters, not words.
      assert.deepStrictEqual(groupsOf('settings'), [])
      assert.deepStrictEqual(groupsOf('land'), ['Land this thread into its base'])
      assert.strictEqual(PaletteRows.rows({ query: 'settings', context, actions: pageActions() })[0]?.label, 'Open settings')
    } finally {
      remove()
    }
  })

  it('finds a panel by the words its kind declares, not only its title (dogfood 2026-12-04 #10)', () => {
    const keys = (query: string) => PaletteRows.rows({ query, context, actions: pageActions() }).map(row => row.key)
    const remove = pageRegistry.registerKind({ id: 'test.graph', title: 'VCS graph', plugin: 'test', keywords: 'jj git revisions commits' })
    try {
      for (const query of ['graph', 'revisions', 'commits', 'git']) assert.include(keys(query), 'action:panel.open:test.graph', query)
    } finally {
      remove()
    }
  })

  it('leaves out a plugin’s Settings section while plugins.list reports its plugin off, and lists it before plugins.list answers', () => {
    const labels = (query: string, over: Partial<PaletteContext>) => rowsOf({ query, context: { ...context, ...over } }).map(row => row.label)
    const remove = pageRegistry.registerSettingsSection({ plugin: 'memory', id: 'memory', title: 'Memory', group: 'harness' })
    try {
      assert.notInclude(labels('Settings: Memory', { pluginsLoaded: true, enabledPlugins: [] }), 'Settings: Memory')
      assert.include(labels('Settings: Memory', { pluginsLoaded: true, enabledPlugins: ['memory'] }), 'Settings: Memory')
      // A slow plugins.list must not blank the palette: until it answers, every row is listed.
      assert.include(labels('Settings: Memory', { pluginsLoaded: false, enabledPlugins: [] }), 'Settings: Memory')
    } finally {
      remove()
    }
    // A view the core always answers carries no plugin, so the switch never hides it.
    assert.include(labels('Settings: Health', { pluginsLoaded: true, enabledPlugins: [] }), 'Settings: Health')
  })

  it('lists nothing before the shell actions arrive, and every row runs a declared page action', () => {
    assert.deepStrictEqual(PaletteRows.rows({ query: '', context }), [])
    const names = new Set(shellActions.map(action => action.name))
    for (const row of rowsOf({ query: 'theme', context })) {
      assert.strictEqual(row.action._tag, 'Page')
      if (row.action._tag === 'Page') assert.isTrue(names.has(row.action.name), row.action.name)
    }
  })

  it('offers sending and attaching only while the message box can take them', () => {
    const keys = (over: Partial<typeof context>, query = '') =>
      rowsOf({ query, context: { ...context, busy: false, pendingApproval: null, ...over } }).map(row => row.key)
    assert.notInclude(keys({}), 'action:composer.send')
    assert.include(keys({ canSend: true }), 'action:composer.send')
    assert.notInclude(keys({ canAttach: true }), 'action:composer.pickfiles', 'attaching is listed for a query only')
    assert.include(keys({ canAttach: true }, 'attach'), 'action:composer.pickfiles')
    assert.notInclude(keys({ canAttach: false }, 'attach'), 'action:composer.pickfiles')
  })

  it('offers the pending review decision, and nothing on a new thread', () => {
    const rows = rowsOf({
      query: '',
      context: { ...context, busy: false, pendingApproval: null, pendingReview: { reviewId: 'review-1' } },
    })
    assert.deepStrictEqual(
      rows.slice(0, 3).map(row => [row.key, row.label, row.action]),
      [
        ['action:review.accept', 'Accept review', { _tag: 'Page', name: 'review.accept', input: {} }],
        ['action:review.requestchanges', 'Request changes', { _tag: 'Page', name: 'review.requestchanges', input: {} }],
        ['action:review.reject', 'Reject review', { _tag: 'Page', name: 'review.reject', input: { confirm: true } }],
      ],
    )
    assert.deepStrictEqual(
      rows.slice(-3).map(row => row.key),
      ['action:thread.holds', 'action:shortcuts.open', 'action:island.discover'],
    )
  })

  it('leaves out approval and interrupt when no run waits on them', () => {
    const rows = rowsOf({ query: '', context: { ...context, busy: false, pendingApproval: null } })
    assert.notInclude(
      rows.map(row => row.key),
      'action:approval.approve',
    )
    assert.notInclude(
      rows.map(row => row.key),
      'action:run.interrupt',
    )
  })

  it('offers Retry only while the thread’s last turn failed (dogfood 2026-12-04 #5)', () => {
    const keys = (runFailed: boolean) => rowsOf({ query: '', context: { ...context, busy: false, pendingApproval: null, runFailed } }).map(row => row.key)
    assert.notInclude(keys(false), 'action:run.retry')
    assert.include(keys(true), 'action:run.retry')
  })

  it('fuzzy-filters actions by label or keyword', () => {
    const rows = rowsOf({ query: 'stop', context })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      ['action:run.interrupt'],
    )
    const settings = rowsOf({ query: 'sett', context })
    assert.deepStrictEqual(
      settings.map(row => row.key),
      ['action:settings.open', 'action:settings.tab', 'action:island.health', 'action:island.backup'],
    )
    // A registered Settings island is listed for a query naming it, and never at rest: the strip has enough tabs.
    assert.deepStrictEqual(
      rowsOf({ query: 'backup', context }).map(row => [row.key, row.label]),
      [['action:island.backup', 'Settings: Backup']],
    )
    assert.deepStrictEqual(rowsOf({ query: 'dark', context }).map(row => row.key)[0], 'action:theme.choose:dark')
  })

  it('finds a plugin’s own Settings section by name while its plugin is on, never at rest', () => {
    const remove = pageRegistry.registerSettingsSection({ plugin: 'members', id: 'members', title: 'Members', group: 'harness', keywords: 'roles invite' })
    try {
      assert.deepStrictEqual(
        rowsOf({ query: 'members', context }).map(row => [row.key, row.label, row.action]),
        [['action:settings.section:plugin:members', 'Settings: Members', { _tag: 'Page', name: 'settings.section', input: { section: 'plugin:members' } }]],
      )
      assert.notInclude(
        rowsOf({ query: '', context }).map(row => row.key),
        'action:settings.section:plugin:members',
      )
      const off = { ...context, pluginsLoaded: true, enabledPlugins: ['threads'] }
      assert.deepStrictEqual(
        rowsOf({ query: 'members', context: off }).map(row => row.key),
        [],
      )
    } finally {
      remove()
    }
  })

  it('lists what a plugin’s scope found under its title, each row running the page command the scope names', () => {
    const rows = rowsOf({ query: 'other thread', scoped: threadRow('t2', 'Other thread', 'working'), context: { ...context, composerOpen: false } })
    assert.deepStrictEqual(
      rows.map(row => [row.group, row.key, row.state]),
      [['Threads', 'scope:threads.threads:t2', 'working']],
    )
    assert.deepStrictEqual(rows[0]?.action, { _tag: 'Page', name: 'thread.open', input: { threadId: 't2' } })
  })

  it('lists one scope alone in its tab, and the commands alone for `>`', () => {
    const scoped = threadRow('t2', 'Other thread')
    assert.deepStrictEqual(
      rowsOf({ query: '', scoped, scope: threadsScope.id, context }).map(row => row.key),
      ['scope:threads.threads:t2'],
      'the tab at rest lists its recent rows, no command',
    )
    const commands = rowsOf({ query: 'stop', scoped, scope: commandsOnly, context }).map(row => row.key)
    assert.deepStrictEqual(commands, ['action:run.interrupt'])
    assert.deepStrictEqual(
      rowsOf({ query: '', scoped: { scopes: [], rows: {} }, scope: threadsScope.id, context })
        .map(row => row.key)
        .slice(0, 1),
      ['action:approval.approve'],
      'a tab whose plugin is off is no tab: Everything lists',
    )
  })

  it('keys every row it lists apart, so a query that names several rows of one action draws them all', () => {
    // `t` names the four Effort rows by "thinking": one shared key made the list throw and the palette vanish.
    for (const query of ['', 'effort', 'theme', ...'abcdefghijklmnopqrstuvwxyz']) {
      for (const over of [context, { ...context, threadId: '', runId: '', busy: false, pendingApproval: null }]) {
        const keys = rowsOf({ query, context: over }).map(row => row.key)
        assert.deepStrictEqual(keys, [...new Set(keys)], `${query} in ${over.threadId === '' ? 'a new thread' : 'a thread'}`)
      }
    }
  })

  it('keeps a family of rows behind one row that opens their page, as Linear nests Change theme…', () => {
    const resting = rowsOf({ query: '', context })
    const parent = resting.find(row => row.key === 'action:theme.choose:page')
    assert.strictEqual(parent?.label, 'Change theme…')
    assert.strictEqual(parent?.opens, 'page:theme.choose')
    assert.notInclude(
      resting.map(row => row.key),
      'action:theme.choose:dark',
    )
    const page = rowsOf({ query: '', scope: 'page:theme.choose', context })
    assert.include(
      page.map(row => row.key),
      'action:theme.choose:dark',
    )
    assert.isTrue(
      page.every(row => row.group === 'Change theme…' && row.key.startsWith('action:theme.choose:') && row.opens === undefined),
      'the page lists its own rows alone',
    )
    assert.deepStrictEqual(rowsOf({ query: 'dark', scope: 'page:theme.choose', context }).map(row => row.key)[0], 'action:theme.choose:dark')
    // A query in Everything still finds a nested row directly, as Linear's search reaches into its pages.
    assert.strictEqual(rowsOf({ query: 'dark', context }).map(row => row.key)[0], 'action:theme.choose:dark')
  })

  it('wraps the highlight through every row', () => {
    const rows = rowsOf({ query: '', context: { ...context, busy: false, pendingApproval: null } })
    assert.strictEqual(PaletteRows.nextKey(rows, '', 1), 'action:thread.new')
    assert.strictEqual(PaletteRows.nextKey(rows, 'action:thread.new', 1), 'action:picker.open')
    assert.strictEqual(PaletteRows.nextKey(rows, 'action:thread.holds', 1), 'action:shortcuts.open')
    assert.strictEqual(PaletteRows.nextKey(rows, 'action:shortcuts.open', 1), 'action:island.discover')
    assert.strictEqual(PaletteRows.nextKey(rows, 'action:island.discover', 1), 'action:thread.new')
    assert.strictEqual(PaletteRows.nextKey(rows, 'action:thread.new', -1), 'action:island.discover')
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
    const rows = rowsOf({ query: 'new', scoped: threadRow('t9', 'new ideas'), context, tools })
    assert.deepStrictEqual(
      rows.filter(row => !row.key.startsWith('action:')).map(row => row.key),
      ['scope:threads.threads:t9'],
    )
    const notes = rowsOf({ query: 'notes', scoped: threadRow('t9', 'notes'), context, tools })
    // Curated actions the query happens to match stay first.
    const firstTool = notes.findIndex(row => row.key.startsWith('tool:'))
    assert.isTrue(notes.slice(0, firstTool).every(row => row.key.startsWith('action:')))
    assert.deepStrictEqual(
      notes.slice(firstTool).map(row => row.key),
      ['tool:notes.add', 'scope:threads.threads:t9'],
    )
    assert.deepStrictEqual(notes[firstTool]?.action, { _tag: 'OpenTool', operation: 'notes.add' })
    assert.notInclude(
      rowsOf({ query: '', context, tools }).map(row => row.key),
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
      rowsOf({ query, context: { ...context, threadId }, tools: catalogue })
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
    // A query of punctuation only (the `/` or `@` a slash-command reflex types) names no operation (dogfood 2026-12-05
    // d-web #5: `/` listed all 457).
    for (const query of ['/', '@', '#', '!', '/ @']) assert.deepStrictEqual(operations(query), [], query)
  })

  it('prefers thread actions for a focused thread, but keeps explicit operation ids searchable', () => {
    const rename = [
      tool('code.rename', {}, { title: 'Rename symbol', description: 'Rename a symbol. Runs only when the user asked.' }),
      tool('threads.rename', {}, { description: 'Rename a thread. Runs only when the user asked for it.' }),
    ]
    const operations = (query: string, threadId = 't1') =>
      rowsOf({ query, context: { ...context, threadId }, tools: rename }).filter(row => row.key.startsWith('tool:'))
    assert.deepInclude(operations('rename')[0], { key: 'tool:threads.rename', label: 'Threads: Rename', description: 'Rename a thread.' })
    assert.deepInclude(operations('code rename')[0], { key: 'tool:code.rename', label: 'Rename symbol', description: 'Rename a symbol.' })
    assert.strictEqual(operations('rename', '')[0]?.key, 'tool:code.rename')
    assert.strictEqual(operations('symbol')[0]?.key, 'tool:code.rename')
  })

  // Owner round 22 (r22-img2): "Run one action of a paired terminal" with a bare `pairing *` field is not for people.
  it('Everything lists the operations meant for people; plumbing and fields nobody can fill wait under `>`', () => {
    const catalogue = [
      ...tools,
      tool(
        'tui.call',
        { type: 'object', required: ['pairing', 'action'], properties: { pairing: { type: 'string' }, action: { type: 'string' } } },
        { title: 'Run one action of a paired terminal', audience: 'agents' },
      ),
      tool(
        'tui.tools',
        { type: 'object', required: ['pairing'], properties: { pairing: { type: 'string' } } },
        { title: 'The actions a paired terminal offers' },
      ),
      tool('threads.rename', { type: 'object', required: ['threadId', 'title'], properties: { threadId: { type: 'string' }, title: { type: 'string' } } }),
      tool(
        'backlog.move',
        { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
        { complete: { id: { list: 'backlog.list', rows: 'items' } } },
      ),
    ]
    const operations = (query: string, scope?: string) =>
      rowsOf({ query, context, tools: catalogue, scope: scope ?? '' })
        .filter(row => row.key.startsWith('tool:'))
        .map(row => row.key)
    assert.deepStrictEqual(operations('terminal'), [], 'an agent-facing operation and one asking for an id with no list are not offered')
    assert.deepStrictEqual(operations('terminal', commandsOnly), ['tool:tui.call', 'tool:tui.tools'], '`>` keeps every operation for power users')
    assert.deepStrictEqual(operations('notes'), ['tool:notes.add'])
    // An id a list names (a declared completion, or a thread the threads list holds) is a picker, so the row stays.
    assert.deepStrictEqual(operations('rename'), ['tool:threads.rename'])
    assert.deepStrictEqual(operations('backlog move'), ['tool:backlog.move'])
  })

  it('a form names each field for a person: a title, the description, the default as a placeholder, a picker for an id', () => {
    const complete = tool(
      'goals.complete',
      {
        type: 'object',
        required: ['evidence'],
        properties: {
          threadId: { type: 'string', description: 'Defaults to the calling thread.' },
          evidence: { type: 'string', description: 'Concrete `evidence` that every requirement is met.' },
          limit: { type: 'integer', description: 'How many to read. Default 20.' },
        },
      },
      { title: 'Complete a goal' },
    )
    const form = PaletteTools.formOf(complete)
    assert.isTrue(form.stepped, 'three fields or fewer are asked one at a time')
    assert.deepStrictEqual(
      form.fields.map(field => ({
        name: field.name,
        label: field.label,
        description: field.description,
        placeholder: field.placeholder,
        picker: field.picker?.list,
      })),
      [
        { name: 'threadId', label: 'Thread', description: '', placeholder: 'the calling thread', picker: 'threads.list' },
        { name: 'evidence', label: 'Evidence', description: 'Concrete `evidence` that every requirement is met.', placeholder: '', picker: undefined },
        { name: 'limit', label: 'Limit', description: 'How many to read.', placeholder: '20', picker: undefined },
      ],
    )
    assert.isFalse(PaletteTools.formOf(tools[0] ?? complete).stepped, 'more fields are one form')
  })

  it('a picker lists the rows of its list: their id, and their title or name to read', () => {
    assert.deepStrictEqual(
      PaletteTools.pickOptions(
        { list: 'threads.list', rows: 'threads' },
        { threads: [{ id: 't1', title: 'Fix the login' }, { id: 't2', name: 'other' }, { nope: 1 }] },
      ),
      [
        { value: 't1', label: 'Fix the login' },
        { value: 't2', label: 'other' },
      ],
    )
    assert.deepStrictEqual(
      PaletteTools.pickOptions({ list: 'spaces.list', rows: 'spaces', value: 'slug', label: 'title' }, { spaces: [{ slug: 'docs', title: 'Docs' }] }),
      [{ value: 'docs', label: 'Docs' }],
    )
  })

  it('a filled form becomes the input its schema expects: typed text read by each field’s shape, set values kept, empty text left out', () => {
    const add = tools[0]
    assert.isDefined(add)
    if (add === undefined) return
    const form = {
      ...ToolCatalog.formFor('notes.add'),
      value: { tags: ['a', 'b'], pinned: true },
      drafts: { text: 'hi', limit: '3', 'due/day': '4', extra: '{"x":1}', unused: '' },
    }
    assert.deepStrictEqual(PaletteTools.inputOf(add, form), {
      input: { tags: ['a', 'b'], pinned: true, text: 'hi', limit: 3, due: { day: 4 }, extra: { x: 1 } },
    })
    assert.deepStrictEqual(PaletteTools.inputOf(add, ToolCatalog.formFor('notes.add')), { error: 'Fill in Text.' })
    assert.deepStrictEqual(PaletteTools.inputOf(add, { ...form, drafts: { text: 'hi', limit: 'many' } }), { error: 'Limit needs a number.' })
    assert.deepStrictEqual(PaletteTools.inputOf(add, { ...form, drafts: { text: 'hi', extra: '{' } }), { error: 'Extra is not JSON.' })
  })

  it('a destructive action runs only once confirmed, and the confirmation sets the opt-in field', () => {
    const remove = tools[1]
    assert.isDefined(remove)
    if (remove === undefined) return
    assert.isTrue(PaletteTools.isDestructive(remove))
    const form = { ...ToolCatalog.formFor('notes.remove'), drafts: { id: 'n1' } }
    assert.include(Object.values(PaletteTools.inputOf(remove, form)).join(''), 'Confirm first')
    assert.deepStrictEqual(PaletteTools.inputOf(remove, { ...form, confirmed: true }), { input: { id: 'n1', confirm: true } })
  })
})
