// @vitest-environment happy-dom
import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@maocode/docklayout'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Layer, Option, Path, Queue, Schema } from 'effect'
import { IslandEvents, IslandParams, mountIsland } from '../src/web/effect-ui/island.ts'
import type { IslandEntry } from '../src/web/effect-ui/islands.ts'
import { islands } from '../src/web/effect-ui/islands.ts'
import { islandActions } from '../src/web/shell-actions.ts'
import { IslandHostMessage } from '../src/web/shell/chrome-parts.ts'
import { islandChild } from '../src/web/shell/children.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { ThreadPanelPart } from '../src/web/shell/thread/thread-panel-part.ts'
import { bootModel, shellRegistry, shellUpdate } from './fixtures/shell-root.ts'

/**
 * The registry every web view lands in (plans/ui-parity.md W0): one entry gives a palette row, a panel kind and a host
 * that mounts the view with its own params. The entries here are the example the plan asks for: a real Effect UI
 * component reading `IslandParams`, mounted twice, so two panels never share one.
 */
const FakeMessage = UiSchema.TaggedEnum({ Loaded: { threadId: Schema.String } })

/** Reads the panel's params as a component does: a Mount's props are fixed, the panel's params are a service. */
class ReadParams extends Command.Service<ReadParams>()('island-test/ReadParams', { args: {}, success: FakeMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () => Effect.succeed(FakeMessage.Loaded({ threadId: params['threadId'] ?? '' }))
    }),
  )
}

const FakeIsland = Html.component({ name: 'FakeIsland', model: Schema.Struct({ threadId: Schema.String }), message: FakeMessage, events: IslandEvents })
  .make({
    init: $ => $.set({ threadId: '' }).run(ReadParams.make()),
    // The view got its params: it says so with the one event an island has, which is also the test's ready signal.
    update: { Loaded: ($, { threadId }) => $.set({ threadId }).emit(IslandEvents.OpenPanel({ kind: 'fake-panel', params: { threadId } })) },
    view: (h, model) => h.div.attr('id', 'fake-thread').children(model.threadId),
  })
  .pipe(Component.provide([ReadParams.layer]))

const entry = (id: string, label: string, place: IslandEntry['place'], params?: ReadonlyArray<string>, onLoad: () => void = () => undefined): IslandEntry => {
  const base = {
    id,
    label,
    icon: '',
    place,
    load: () => {
      onLoad()
      return Promise.resolve({ component: FakeIsland, events: IslandEvents })
    },
  }
  return params === undefined ? base : { ...base, params }
}

const everything = {
  query: '',
  threadId: 't1',
  runId: '',
  busy: false,
  pendingApproval: null,
  pendingReview: null,
  heldBudgets: [],
  composerOpen: false,
  canSend: false,
  canAttach: false,
  pluginPanels: [],
  enabledPlugins: [],
  pluginsLoaded: false,
}

/** The shell with one thread tab focused on `threadId`. */
const withThread = (threadId: string) => {
  const shell = bootModel()
  const panel = ThreadPanelPart.init().model
  return { ...shell, currentPanel: 'p1', threads: { p1: { ...panel, threadView: { ...panel.threadView, threadId } } } }
}

describe('islands registry', () => {
  it('gives each island one palette row, whose panel row opens that kind with the focused thread', () => {
    const [panelRow] = islandActions([entry('fake-panel', 'Fake panel', 'panel', ['threadId'])])
    assert.isDefined(panelRow)
    if (panelRow === undefined) return
    assert.deepStrictEqual(
      panelRow.palette(everything).map(row => row.label),
      ['Open Fake panel'],
    )
    assert.deepStrictEqual(panelRow.run({ m: ShellMessage, model: withThread('t1'), correlationId: '', input: {} }), [
      ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'fake-panel', params: { threadId: 't1' } }) }),
    ])
  })

  it('opens a Settings section island on its own tab', () => {
    const [settingsRow] = islandActions([entry('fake-settings', 'Fake settings', 'settings')])
    assert.isDefined(settingsRow)
    if (settingsRow === undefined) return
    assert.deepStrictEqual(
      settingsRow.palette(everything).map(row => row.label),
      ['Settings: Fake settings'],
    )
    assert.deepStrictEqual(settingsRow.run({ m: ShellMessage, model: withThread('t1'), correlationId: '', input: {} }), [
      ShellMessage.OpenedSettings(),
      ShellMessage.GotSettingsSectionsMessage({ message: { _tag: 'Opened', value: 'island:fake-settings', push: false } }),
    ])
  })

  /**
   * The plugin whose operations each built-in view calls, pinned here: the palette leaves a view's row out while its
   * plugin is off (`shell-actions.ts` `pluginOff`), so the id must be the one `plugins.list` reports — the plugin's own
   * id, and the directory it ships in under `plugins/`. A view the core always answers carries none.
   */
  const viewPlugins = {
    workspaces: 'workspace-jj',
    'side-chat': 'side-chat',
    activity: 'activity',
    invite: 'invites',
    checkpoints: 'checkpoints',
    review: 'reviews',
    portals: 'portals',
    members: 'members',
    team: 'team',
    skills: 'skills',
    memory: 'memory',
    instructions: 'instructions',
    models: 'models',
    'mcp-servers': 'mcp',
    'notification-inbox': 'inbox',
    'past-sessions': 'sessions',
    triggers: 'triggers',
    improve: 'self-improve',
  } satisfies Record<string, string>

  /** The views the core answers whatever is installed: their row and their action never wait on a plugin's switch. */
  const coreViews: ReadonlyArray<string> = ['health', 'backup', 'approval-mode', 'session', 'sessions', 'access-requests', 'discover']

  it('names the plugin behind each view, and none for a view the core always answers', () => {
    assert.deepStrictEqual(
      Object.fromEntries(islands.flatMap(each => (each.plugin === undefined ? [] : [[each.id, each.plugin]]))),
      viewPlugins,
      'set each entry’s plugin where the view calls one, and leave it off for the views the core answers',
    )
    for (const id of coreViews) assert.isUndefined(islands.find(each => each.id === id)?.plugin, id)
  })

  it.layer(NodeServices.layer)(it => {
    it.effect('names a plugin that ships in plugins/, under the id its manifest declares', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '../../..')
        const pluginPackage = Schema.Struct({ maocode: Schema.optionalKey(Schema.Struct({ id: Schema.String })) })
        for (const [id, plugin] of Object.entries(viewPlugins)) {
          const folder = path.join(root, 'plugins', plugin)
          assert.isTrue(yield* fs.exists(folder), `the ${id} view names the ${plugin} plugin, which ships in plugins/${plugin}`)
          const text = yield* fs.readFileString(path.join(folder, 'package.json'))
          const declared = Schema.decodeUnknownOption(Schema.fromJsonString(pluginPackage))(text)
          // A plugin whose id lives in its own manifest (`builtin({ id })`) declares none here: its directory is the id.
          if (Option.isSome(declared) && declared.value.maocode !== undefined)
            assert.strictEqual(declared.value.maocode.id, plugin, `plugins/${plugin}/package.json declares its own id`)
        }
      }),
    )
  })

  it('offers the approval mode panel for the focused thread', () => {
    const approval = islandActions(islands).find(each => each.name === 'island.approval-mode')
    assert.isDefined(approval, 'the registry lists the approval mode action')
    if (approval === undefined) return
    assert.deepStrictEqual(
      approval.palette(everything).map(row => row.label),
      ['Open Approval mode'],
    )
    // The panel's `threadId` param is the thread tab in focus, so two threads' panels never share one mode control.
    assert.deepStrictEqual(approval.run({ m: ShellMessage, model: withThread('t1'), correlationId: '', input: {} }), [
      ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'approval-mode', params: { threadId: 't1' } }) }),
    ])
  })

  it('registers a panel kind per panel island: a parameterized one allows several instances, a settings one none', () => {
    const registry = shellRegistry()
    assert.strictEqual(registry.kind('side-chat')?.title, 'Side chat')
    assert.strictEqual(registry.kind('side-chat')?.multiple, true, 'a view of one thread opens once per thread')
    assert.strictEqual(registry.kind('workspaces')?.multiple, false, 'a view without params opens once')
    assert.isUndefined(registry.kind('health'), 'a Settings island is a tab, not a kind')
  })

  it('loads an island’s component on its first draw, not when the shell names it', () => {
    let loads = 0
    const fake = entry('fake-panel', 'Fake panel', 'panel', ['threadId'], () => loads++)
    const first = islandChild(fake, { threadId: 't1' })
    assert.strictEqual(loads, 0, 'naming the child loads nothing')
    assert.strictEqual(islandChild(fake, { threadId: 't1' }), first, 'one child per entry and params, kept between draws')
    assert.notStrictEqual(islandChild(fake, { threadId: 't2' }), first, 'another thread is another child')
  })

  it.effect('mounts two panels of one view into their own elements, each reading its own params', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const first = document.createElement('div')
        const second = document.createElement('div')
        document.body.append(first, second)
        const module = { component: FakeIsland, events: IslandEvents }
        // Each view reports its own params once they arrived: that event is the signal the two mounts settled, no timer.
        const loaded = yield* Queue.unbounded<IslandEvents>()
        const onEvent = (event: IslandEvents) => Queue.offerUnsafe(loaded, event)
        yield* Effect.all([
          mountIsland({
            component: module.component,
            events: module.events,
            props: {},
            element: first,
            layer: Layer.succeed(IslandParams, { threadId: 't1' }),
            onEvent,
          }),
          mountIsland({
            component: module.component,
            events: module.events,
            props: {},
            element: second,
            layer: Layer.succeed(IslandParams, { threadId: 't2' }),
            onEvent,
          }),
        ])
        yield* Queue.take(loaded)
        yield* Queue.take(loaded)
        yield* Effect.yieldNow
        assert.strictEqual(first.querySelector('#fake-thread')?.textContent, 't1')
        assert.strictEqual(second.querySelector('#fake-thread')?.textContent, 't2')
        first.remove()
        second.remove()
      }),
    ),
  )
})

describe('islands in the shell', () => {
  it('turns an island’s OpenPanel event into the layout’s open', () => {
    // `OpenedIslandPanel` opens the kind in the layout; the browser test drives it from a mounted island.
    const next = shellUpdate().update(
      bootModel(),
      ShellMessage.GotIslandHostMessage({ message: IslandHostMessage.OpenPanel({ kind: 'thread', params: { threadId: 't2' } }) }),
    )
    assert.deepStrictEqual(
      next.commands.map(command => (command._tag === 'Interrupt' ? command.name : { name: command.name, args: command.args })),
      [{ name: 'OpenedIslandPanel', args: { kind: 'thread', params: { threadId: 't2' } } }],
    )
  })
})
