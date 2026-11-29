// @vitest-environment happy-dom
import { Command, Component, UiSchema } from '@effect/ui'
import { pageUrl } from './fixtures/url.ts'
import { Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Message as LayoutMessage } from '@maocode/docklayout'
import { Effect, Layer, Queue, Schema } from 'effect'
import type { Html as HtmlNode, HtmlBuilder } from 'foldkit/html'
import { IslandEvents, IslandParams, mountIsland } from '../src/web/effect-ui/island.ts'
import type { IslandEntry } from '../src/web/effect-ui/islands.ts'
import { islands } from '../src/web/effect-ui/islands.ts'
import { registerIslandKinds, registry } from '../src/web/layout.ts'
import { App, threadsApplication } from '../src/web/main.ts'
import { islandActions } from '../src/web/shell-actions.ts'
import { ThreadPanel } from '../src/web/thread-panel.ts'
import { IslandHost, islandHost, Message, OpenedPanel } from '../src/web/views/island-host.ts'
import { body } from '../src/web/views/island-host-body.ts'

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

const icon = <Message>(h: HtmlBuilder<Message>): HtmlNode => h.span([], [])

const entry = (id: string, label: string, place: IslandEntry['place'], params?: ReadonlyArray<string>): IslandEntry => {
  const base = { id, label, icon, place, load: () => Promise.resolve({ component: FakeIsland, events: IslandEvents }) }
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
}

/** The shell with one thread tab focused on `threadId`. */
const withThread = (threadId: string) => {
  const shell = threadsApplication.init(pageUrl()).model
  const panel = ThreadPanel.init().model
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
    assert.deepStrictEqual(panelRow.run({ m: App.Message, model: withThread('t1'), correlationId: '', input: {} }), [
      App.Message.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'fake-panel', params: { threadId: 't1' } }) }),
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
    assert.deepStrictEqual(settingsRow.run({ m: App.Message, model: withThread('t1'), correlationId: '', input: {} }), [
      App.Message.OpenedSettings(),
      App.Message.GotSettingsSectionsMessage({ message: { _tag: 'Opened', value: 'island:fake-settings', push: false } }),
    ])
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
    assert.deepStrictEqual(approval.run({ m: App.Message, model: withThread('t1'), correlationId: '', input: {} }), [
      App.Message.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'approval-mode', params: { threadId: 't1' } }) }),
    ])
  })

  it('registers a panel kind per panel island: a parameterized one allows several instances, a settings one none', () => {
    registerIslandKinds([
      entry('fake-panel', 'Fake panel', 'panel', ['threadId']),
      entry('fake-plain', 'Plain', 'panel'),
      entry('fake-settings', 'Fake settings', 'settings'),
    ])
    assert.strictEqual(registry.kind('fake-panel')?.title, 'Fake panel')
    assert.strictEqual(registry.kind('fake-panel')?.multiple, true)
    assert.strictEqual(registry.kind('fake-plain')?.multiple, false)
    assert.isUndefined(registry.kind('fake-settings'))
  })

  it('loads the host chunk on demand, not at boot', () =>
    Effect.gen(function* () {
      assert.isFalse(islandHost.isLoaded())
      yield* Effect.promise(() => islandHost.load())
      assert.isTrue(islandHost.isLoaded())
      assert.strictEqual(IslandHost.name, 'IslandHost')
    }))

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
  it('turns an island’s OpenPanel event into the host’s out message', () => {
    // The shell half (`OpenedIslandPanel`) maps this out message to the layout's open; that command is exercised by the
    // browser test, which needs the host's lazy chunk loaded before an event can reach it.
    const out = body.update({}, Message.OpenPanel({ kind: 'thread', params: { threadId: 't2' } }))
    assert.deepStrictEqual(out.outMessage, OpenedPanel.make({ kind: 'thread', params: { threadId: 't2' } }))
  })
})
