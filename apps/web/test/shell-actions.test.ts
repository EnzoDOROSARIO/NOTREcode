// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { WebMcpBridge } from '@maocode/webmcp/bridge'
import { pagePanels } from '@maocode/web-plugin/page-panels'
import { Effect } from 'effect'
import { pageRegistry as registry } from '../src/web/shell/page-registry.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { loadShellActions } from '../src/web/views/palette.ts'
import { PaletteRows } from '../src/web/views/palette-rows.ts'
import { shellPageActions } from '../src/web/page-actions.ts'
import { paletteless, type PaletteQuery, shellActions } from '../src/web/shell-actions.ts'
import { ThreadPanelMessage, ThreadPanelPart } from '../src/web/shell/thread/thread-panel-part.ts'
import { bootModel } from './fixtures/shell-root.ts'

const everything: PaletteQuery = {
  query: '',
  threadId: 't1',
  runId: 'run-1',
  busy: true,
  runFailed: true,
  pendingApproval: { runId: 'run-1', approval: 'a1' },
  pendingReview: { reviewId: 'r1' },
  composerOpen: true,
  canSend: true,
  canAttach: true,
  enabledPlugins: [],
  pluginsLoaded: false,
}

/** The shell with one thread tab focused, its message box holding `draft`. */
const withThread = (draft: string) => {
  const shell = bootModel()
  const panel = ThreadPanelPart.init().model
  return { ...shell, currentPanel: 'p1', threads: { p1: { ...panel, threadView: { ...panel.threadView, threadId: 't1', draft } } } }
}

const tools = (model: () => ReturnType<typeof withThread>) => {
  const dispatched: Array<unknown> = []
  const page = { dispatch: (messages: ReadonlyArray<unknown>) => Effect.sync(() => void dispatched.push(...messages)), state: () => ({}) }
  const list = shellPageActions(ShellMessage, model).map(action => WebMcpBridge.pageTool({ action, page }))
  return { list, dispatched, byName: (name: string) => list.find(tool => tool.name === name) }
}

describe('shell actions: one list for the palette and WebMCP', () => {
  it('lists panel kinds registered after the palette loads, without loading their bodies, and removes them when unregistered', async () => {
    const actions = (await Effect.runPromise(loadShellActions))()
    const remove = registry.registerKind({
      id: 'test.tasks',
      title: 'Tasks',
      plugin: 'test',
      body: () => Promise.reject(new Error('Listing a panel must not load its body')),
    })
    try {
      const rows = PaletteRows.rows({ query: 'tasks', context: everything, actions })
      const row = rows.find(row => row.label === 'Open Tasks')
      assert.deepStrictEqual(row?.action, { _tag: 'Page', name: 'panel.open', input: { kind: 'test.tasks' } })
      const opener = actions.find(action => action.name === 'panel.open')
      assert.deepStrictEqual(opener?.run({ m: ShellMessage, model: withThread(''), input: { kind: 'test.tasks' }, correlationId: '' }), [
        ShellMessage.GotPanelsMessage({ message: { _tag: 'OpenedPanel', kind: 'test.tasks', params: {} } }),
      ])
      remove()
      assert.notInclude(
        PaletteRows.rows({ query: 'tasks', context: everything, actions }).map(row => row.label),
        'Open Tasks',
      )
      const refused = opener?.run({ m: ShellMessage, model: withThread(''), input: { kind: 'test.tasks' }, correlationId: '' })
      assert.isString(refused)
    } finally {
      remove()
    }
  })

  it('a kind that needs a param is never offered bare: no palette row, no launcher view, and a bare open names the param', async () => {
    const actions = (await Effect.runPromise(loadShellActions))()
    const remove = registry.registerKind({ id: 'test.plugin', title: 'Plugin', plugin: 'test', params: ['plugin'], needs: ['plugin'] })
    try {
      assert.notInclude(
        PaletteRows.rows({ query: 'plugin', context: everything, actions }).map(row => row.label),
        'Open Plugin',
      )
      const opener = actions.find(action => action.name === 'panel.open')
      const bare = opener?.run({ m: ShellMessage, model: withThread(''), input: { kind: 'test.plugin' }, correlationId: '' })
      assert.isString(bare)
      assert.match(String(bare), /params\.plugin/u)
      assert.deepStrictEqual(
        opener?.run({ m: ShellMessage, model: withThread(''), input: { kind: 'test.plugin', params: { plugin: 'usage' } }, correlationId: '' }),
        [ShellMessage.GotPanelsMessage({ message: { _tag: 'OpenedPanel', kind: 'test.plugin', params: { plugin: 'usage' } } })],
      )
      const views = await pagePanels.views()
      assert.isTrue(views.find(view => view.kind === 'test.plugin')?.bound, 'the launcher leaves a bound view out')
    } finally {
      remove()
    }
  })

  it('lists one opener per built-in: Processes once while its plugin owns the kind, Settings with its tab row', async () => {
    const actions = (await Effect.runPromise(loadShellActions))()
    const labels = (query: string) => PaletteRows.rows({ query, context: everything, actions }).map(row => row.label)
    // The generic opener lists the kind once the processes plugin registers it; no curated row duplicates it.
    const remove = registry.registerKind({ id: 'processes', title: 'Processes', plugin: 'processes', multiple: false })
    try {
      assert.deepStrictEqual(
        labels('processes').filter(label => label === 'Open Processes'),
        ['Open Processes'],
      )
      // The generic opener stays a declared, callable action: only its duplicate row goes.
      assert.isDefined(
        actions.find(action => action.name === 'panel.open'),
        'page.panel.open stays callable',
      )
    } finally {
      remove()
    }
    // Plugin disabled: its kind is gone, and so is its row.
    assert.deepStrictEqual(labels('processes'), [])
    const settings = labels('settings')
    assert.deepStrictEqual(
      settings.filter(label => label.toLowerCase() === 'open settings'),
      ['Open settings'],
    )
    assert.include(settings, 'Open settings as a tab')
  })

  it('every shell action is a palette row, or says why the palette leaves it out', () => {
    const listed = new Set([
      ...['', 'theme', 'profile', 'tab', 'attach'].flatMap(query =>
        shellActions.filter(action => action.palette({ ...everything, query }).length > 0).map(action => action.name),
      ),
      // The new-thread page's own rows (where it works) show only there.
      ...shellActions.filter(action => action.palette({ ...everything, threadId: '', busy: false, runId: '' }).length > 0).map(action => action.name),
    ])
    const names = shellActions.map(action => action.name)
    assert.deepStrictEqual(new Set(names).size, names.length, 'names are unique')
    for (const name of names) assert.isTrue(listed.has(name) !== name in paletteless, `${name}: list it in the palette or say why not in paletteless`)
    for (const name of Object.keys(paletteless)) assert.include(names, name, `${name} in paletteless is not an action`)
  })

  it('offers local actions but keeps approvals, reviews and downstream writes in the human UI', () => {
    const { list } = tools(() => withThread(''))
    const names = list.map(tool => tool.name)
    assert.includeMembers(names, ['page.composer.type', 'page.layout.open', 'page.thread.open'])
    for (const name of [
      'approval.approve',
      'approval.reject',
      'review.accept',
      'review.requestchanges',
      'review.reject',
      'composer.send',
      'run.interrupt',
      'theme.choose',
    ]) {
      assert.notInclude(names, `page.${name}`)
      assert.isDefined(
        shellActions.find(action => action.name === name),
        'the human action still exists',
      )
    }
  })

  it('selects only a visible starter through the same message as a click', async () => {
    const base = withThread('')
    const panel = base.threads.p1
    const model = {
      ...base,
      threads: { p1: { ...panel, threadView: { ...panel.threadView, threadId: '', starters: [{ id: 'one', title: 'One', prompt: 'Do one' }] } } },
    }
    const { byName, dispatched } = tools(() => model)
    await byName('page.composer.starter')?.execute({ id: 'one' })
    assert.deepStrictEqual(dispatched, [
      ShellMessage.GotThreadsMessage({ key: 'p1', message: ThreadPanelMessage.GotThreadViewMessage({ message: { _tag: 'SelectedStarter', id: 'one' } }) }),
    ])
    const refused = await byName('page.composer.starter')?.execute({ id: 'missing' })
    assert.isTrue(refused?.isError)
    assert.lengthOf(dispatched, 1)
  })

  it('lets the paired browser type but not submit a draft', async () => {
    const { byName, dispatched } = tools(() => withThread(''))
    await byName('page.composer.type')?.execute({ text: 'hello' })
    assert.isUndefined(byName('page.composer.send'))
    assert.deepStrictEqual(dispatched, [
      ShellMessage.GotThreadsMessage({
        key: 'p1',
        message: ThreadPanelMessage.GotThreadViewMessage({ message: { _tag: 'UpdatedDraft', value: 'hello' } }),
      }),
    ])
    const refused = await byName('page.composer.removeattachment')?.execute({ index: 0 })
    assert.isTrue(refused?.isError)
    assert.lengthOf(dispatched, 1)
  })
})
