import { assert, describe, it } from '@effect/vitest'
import { WebMcpBridge } from '@maocode/webmcp/bridge'
import { Effect } from 'effect'
import { App, threadsApplication } from '../src/web/main.ts'
import { registry } from '../src/web/layout.ts'
import { loadShellActions, Palette } from '../src/web/views/palette.ts'
import { shellPageActions } from '../src/web/page-actions.ts'
import { paletteless, type PaletteQuery, shellActions } from '../src/web/shell-actions.ts'
import { ThreadPanel, ThreadPanelMessage } from '../src/web/thread-panel.ts'

const everything: PaletteQuery = {
  query: '',
  threadId: 't1',
  runId: 'run-1',
  busy: true,
  pendingApproval: { runId: 'run-1', approval: 'a1' },
  pendingReview: { reviewId: 'r1' },
  heldBudgets: [{ budgetId: 'daily', runs: 1 }],
  composerOpen: true,
  canSend: true,
  canAttach: true,
  pluginPanels: ['processes'],
}

/** The shell with one thread tab focused, its message box holding `draft`. */
const withThread = (draft: string) => {
  const shell = threadsApplication.init().model
  const panel = ThreadPanel.init().model
  return { ...shell, currentPanel: 'p1', threads: { p1: { ...panel, threadView: { ...panel.threadView, threadId: 't1', draft } } } }
}

const tools = (model: () => ReturnType<typeof withThread>) => {
  const dispatched: Array<unknown> = []
  const page = { dispatch: (messages: ReadonlyArray<unknown>) => Effect.sync(() => void dispatched.push(...messages)), state: () => ({}) }
  const list = shellPageActions(App.Message, model).map(action => WebMcpBridge.pageTool({ action, page }))
  return { list, dispatched, byName: (name: string) => list.find(tool => tool.name === name) }
}

describe('shell actions: one list for the palette and WebMCP', () => {
  it('lists panel kinds registered after the palette loads, without loading their bodies, and removes them when unregistered', async () => {
    const actions = await Effect.runPromise(loadShellActions)
    const remove = registry.registerKind({
      id: 'test.tasks',
      title: 'Tasks',
      plugin: 'test',
      body: () => Promise.reject(new Error('Listing a panel must not load its body')),
    })
    try {
      const rows = Palette.rows({ query: 'tasks', context: everything, hits: [], actions })
      const row = rows.find(row => row.label === 'Open Tasks')
      assert.deepStrictEqual(row?.action, { _tag: 'Page', name: 'panel.open', input: { kind: 'test.tasks' } })
      const opener = actions.find(action => action.name === 'panel.open')
      assert.deepStrictEqual(opener?.run({ m: App.Message, model: withThread(''), input: { kind: 'test.tasks' }, correlationId: '' }), [
        App.Message.GotPanelsMessage({ message: { _tag: 'OpenedPanel', kind: 'test.tasks', params: {} } }),
      ])
      remove()
      assert.notInclude(
        Palette.rows({ query: 'tasks', context: everything, hits: [], actions }).map(row => row.label),
        'Open Tasks',
      )
      const refused = opener?.run({ m: App.Message, model: withThread(''), input: { kind: 'test.tasks' }, correlationId: '' })
      assert.isString(refused)
    } finally {
      remove()
    }
  })

  it('every shell action is a palette row, or says why the palette leaves it out', () => {
    const listed = new Set(
      ['', 'theme', 'profile', 'tab', 'attach'].flatMap(query =>
        shellActions.filter(action => action.palette({ ...everything, query }).length > 0).map(action => action.name),
      ),
    )
    const names = shellActions.map(action => action.name)
    assert.deepStrictEqual(new Set(names).size, names.length, 'names are unique')
    for (const name of names) assert.isTrue(listed.has(name) !== name in paletteless, `${name}: list it in the palette or say why not in paletteless`)
    for (const name of Object.keys(paletteless)) assert.include(names, name, `${name} in paletteless is not an action`)
  })

  it('WebMCP registers every shell action and layout action as page.<name>, destructive ones behind confirm', () => {
    const { list, byName } = tools(() => withThread(''))
    const names = list.map(tool => tool.name)
    for (const action of shellActions) assert.include(names, `page.${action.name}`)
    for (const name of [
      'page.composer.type',
      'page.composer.send',
      'page.composer.attach',
      'page.review.accept',
      'page.review.requestChanges',
      'page.layout.open',
    ])
      assert.include(names, name)
    const reject = byName('page.review.reject')
    assert.isTrue(reject?.annotations?.consequentialHint)
    assert.deepInclude(reject?.inputSchema, { required: ['confirm'] })
  })

  it('composer actions reach the focused thread’s message box, with the WebMCP correlation id on the send', () =>
    Effect.gen(function* () {
      let model = withThread('')
      const { byName, dispatched } = tools(() => model)
      yield* Effect.promise(() => Promise.resolve(byName('page.composer.type')?.execute({ text: 'hello' })))
      model = withThread('hello')
      yield* Effect.promise(() => Promise.resolve(byName('page.composer.send')?.execute({})))
      assert.deepStrictEqual(dispatched, [
        App.Message.GotThreadsMessage({
          key: 'p1',
          message: ThreadPanelMessage.GotThreadViewMessage({ message: { _tag: 'UpdatedDraft', value: 'hello' } }),
        }),
        App.Message.GotThreadsMessage({
          key: 'p1',
          message: ThreadPanelMessage.GotThreadViewMessage({ message: { _tag: 'Submitted', correlationId: 'webmcp:page.composer.send:2' } }),
        }),
      ])
    }).pipe(Effect.runPromise))

  it('refuses what the page cannot do now, and dispatches nothing', () =>
    Effect.gen(function* () {
      const { byName, dispatched } = tools(() => withThread(''))
      const refusals = yield* Effect.promise(() =>
        Promise.all([
          byName('page.composer.send')?.execute({}),
          byName('page.review.accept')?.execute({}),
          byName('page.review.reject')?.execute({}),
          byName('page.composer.removeAttachment')?.execute({ index: 0 }),
          byName('page.composer.attach')?.execute({ files: [{ name: 'a.txt' }] }),
        ]),
      )
      assert.deepStrictEqual(
        refusals.map(result => result?.isError),
        [true, true, true, true, true],
      )
      assert.include(JSON.stringify(refusals[0]), 'The message box is empty')
      assert.include(JSON.stringify(refusals[1]), 'no review waiting')
      assert.deepStrictEqual(dispatched, [])
    }).pipe(Effect.runPromise))
})
