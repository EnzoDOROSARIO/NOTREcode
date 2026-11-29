import { describe, expect, it } from '@effect/vitest'
import { Scene } from 'foldkit/test'
import { documentVersion, emptyLayout, type Layout, layoutProblem, type LayoutDocument, Layouts } from '../src/layout/index.ts'
import { Message, type Model } from '../src/model.ts'
import { createRegistry, slotItemKey } from '../src/registry.ts'
import { FocusSelector, documentOf, makeUpdate } from '../src/update.ts'
import { initialModel } from '../src/panels.ts'
import { makeView } from '../src/view.ts'
import { counterBody, noteText, notesBody, statusBody } from './demo/panels.ts'

const setup = async (defaultDocument: () => LayoutDocument = () => ({ version: documentVersion, layout: emptyLayout, states: {} })) => {
  const registry = createRegistry()
  registry.registerKind({ id: 'notes', title: 'Notes', body: () => Promise.resolve(notesBody) })
  registry.registerKind({ id: 'counter', title: 'Counter', multiple: false, body: () => Promise.resolve(counterBody) })
  registry.registerKind({ id: 'thread', title: 'Thread', instanceKey: params => String(params.threadId) })
  registry.registerSlotItem({ slot: 'statusbar.items', id: 'panels', body: () => Promise.resolve(statusBody) })
  await Promise.all([registry.load('notes'), registry.load('counter')])
  const update = makeUpdate({ registry, defaultDocument })
  let model: Model = { ...initialModel({ document: defaultDocument(), kinds: registry.version() }), restored: true }
  const names: Array<string> = []
  const send = (message: Message) => {
    const result = update(model, message)
    model = result.model
    names.push(...(result.commands ?? []).map(command => command.name))
    expect(layoutProblem(model.layout)).toBeUndefined()
    return model
  }
  return { registry, update, send, current: () => model, commands: () => names }
}

const edit = (instance: string, text: string) => Message.GotBodyMessage({ instance, body: 'notes', input: {}, message: { _tag: 'Edited', text } })

describe('layout update', () => {
  it('keeps independent state for two instances of one kind, and persists both', async () => {
    const { send, registry, current } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: { topic: 'a' } }))
    send(Message.OpenedPanel({ kind: 'notes', params: { topic: 'b' } }))
    send(edit('p0', 'alpha'))
    send(edit('p2', 'beta'))
    send(edit('p0', 'alpha 2'))
    expect(noteText(current().states.p0)).toBe('alpha 2')
    expect(noteText(current().states.p2)).toBe('beta')
    expect(documentOf(current(), registry).states).toEqual({ p0: { text: 'alpha 2' }, p2: { text: 'beta' } })
    send(Message.ClosedTab({ panel: 'p0' }))
    expect(Object.keys(current().states)).toEqual(['p2'])
  })

  it('refuses a body message that does not match its Schema', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    const before = current()
    send(Message.GotBodyMessage({ instance: 'p0', body: 'notes', input: {}, message: { _tag: 'Edited', text: 3 } }))
    expect(current()).toBe(before)
  })

  it('focuses the open instance for a single-instance kind or the same instance key', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'counter', params: {} }))
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't1' } }))
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't2' } }))
    send(Message.OpenedPanel({ kind: 'counter', params: {} }))
    expect(current().layout.groups.g1?.active).toBe('p0')
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't1' } }))
    expect(Object.values(current().layout.panels).map(panel => panel.kind)).toEqual(['counter', 'thread', 'thread'])
    expect(current().layout.groups.g1?.active).toBe('p2')
  })

  it('shows another instance in the focused panel on replace, and opens a tab when the focused panel is another kind', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't1' }, title: 'One' }))
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't2' }, title: 'Two', replace: true }))
    expect(Object.values(current().layout.panels).map(panel => [panel.id, panel.params, panel.title])).toEqual([['p0', { threadId: 't2' }, 'Two']])
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't3' }, replace: true }))
    expect(current().layout.panels.p0?.title, 'a retarget without a title drops the old one').toBeUndefined()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't4' }, replace: true }))
    expect(Object.keys(current().layout.panels)).toEqual(['p0', 'p2', 'p3'])
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't3' }, replace: true }))
    expect(current().layout.groups.g1?.active, 'an open instance is focused, not duplicated').toBe('p0')
  })

  it('closes a second instance of a single-instance kind or key in a restored or applied document', async () => {
    const leaf = (group: string) => ({ size: 0.25, node: { _tag: 'Leaf' as const, group } })
    const layout: Layout = {
      ...emptyLayout,
      root: { _tag: 'Branch' as const, orientation: 'row' as const, children: ['g1', 'g2', 'g3', 'g4'].map(leaf) },
      groups: {
        g1: { id: 'g1', panels: ['p1'], active: 'p1' },
        g2: { id: 'g2', panels: ['p2', 'p5'], active: 'p2' },
        g3: { id: 'g3', panels: ['p3'], active: 'p3' },
        g4: { id: 'g4', panels: ['p4'], active: 'p4' },
      },
      panels: {
        p1: { id: 'p1', kind: 'counter', params: {} },
        p2: { id: 'p2', kind: 'counter', params: {} },
        p3: { id: 'p3', kind: 'thread', params: { threadId: 't1' } },
        p4: { id: 'p4', kind: 'thread', params: { threadId: 't1' } },
        p5: { id: 'p5', kind: 'notes', params: {} },
      },
      active: 'g1',
      seq: 6,
    }
    const document: LayoutDocument = { version: documentVersion, layout, states: {} }
    const { send, current } = await setup()
    send(Message.Restored({ document, notice: '' }))
    expect(Object.keys(current().layout.panels).sort()).toEqual(['p1', 'p3', 'p5'])
    send(Message.AppliedDocument({ document }))
    expect(Object.keys(current().layout.panels).sort()).toEqual(['p1', 'p3', 'p5'])
  })

  it('drags a tab past the threshold onto a group edge, and a click never moves it', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    const target = { _tag: 'Edge', group: 'g1', edge: 'right' } as const
    send(Message.PressedTab({ panel: 'p0', x: 10, y: 10, button: 0 }))
    send(Message.PointerMoved({ x: 12, y: 11, target, extent: 0, width: 800, height: 600 }))
    expect(current().gesture.value).toBe('pressed')
    send(Message.PointerReleased())
    expect(current().layout.root).toEqual({ _tag: 'Leaf', group: 'g1' })
    send(Message.PressedTab({ panel: 'p0', x: 10, y: 10, button: 0 }))
    send(Message.PointerMoved({ x: 400, y: 300, target, extent: 0, width: 800, height: 600 }))
    expect(current().gesture).toMatchObject({ value: 'dragging', context: { panel: 'p0', target } })
    send(Message.PointerReleased())
    expect(current().gesture.value).toBe('idle')
    expect(current().layout.root).toMatchObject({ _tag: 'Branch', orientation: 'row' })
    expect(current().layout.groups.g3?.panels).toEqual(['p0'])
  })

  it('cancels a drag with Escape and ignores a secondary button', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.PressedTab({ panel: 'p0', x: 0, y: 0, button: 2 }))
    expect(current().gesture.value).toBe('idle')
    send(Message.PressedTab({ panel: 'p0', x: 0, y: 0, button: 0 }))
    send(Message.PointerMoved({ x: 100, y: 0, target: { _tag: 'Root', edge: 'left' }, extent: 0, width: 800, height: 600 }))
    const layout = current().layout
    send(Message.GestureCancelled())
    send(Message.PointerReleased())
    expect(current().layout).toBe(layout)
  })

  it('resizes from the press position against the branch extent, and Escape restores the sizes', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.OpenedPanel({ kind: 'notes', params: {}, to: { _tag: 'Root', edge: 'bottom' } }))
    const sizes = () => {
      const root = current().layout.root
      return root?._tag === 'Branch' ? root.children.map(child => Number(child.size.toFixed(3))) : []
    }
    send(Message.PressedSplitter({ path: [], index: 0, x: 0, y: 500 }))
    send(Message.PointerMoved({ x: 0, y: 700, target: null, extent: 1000, width: 1000, height: 1000 }))
    expect(sizes()).toEqual([0.7, 0.3])
    const revision = current().revision
    send(Message.PointerReleased())
    expect(current().revision).toBe(revision + 1)
    send(Message.PressedSplitter({ path: [], index: 0, x: 0, y: 500 }))
    send(Message.PointerMoved({ x: 0, y: 5000, target: null, extent: 1000, width: 1000, height: 1000 }))
    expect(sizes()).toEqual([0.95, 0.05])
    send(Message.GestureCancelled())
    expect(sizes()).toEqual([0.7, 0.3])
    send(Message.NudgedSplitter({ path: [], index: 0, delta: -0.2 }))
    expect(sizes()).toEqual([0.5, 0.5])
  })

  it('restores a saved document, decoding a stored state on its first message', async () => {
    const layout = Layouts.openPanel(Layouts.openPanel(emptyLayout, { kind: 'counter' }), { kind: 'notes', to: { _tag: 'Root', edge: 'right' } })
    const { send, current } = await setup()
    send(Message.Restored({ document: { version: documentVersion, layout, states: { p0: { count: 5 } } }, notice: '' }))
    expect(current().layout).toEqual(layout)
    send(Message.GotBodyMessage({ instance: 'p0', body: 'counter', input: {}, message: { _tag: 'Incremented' } }))
    expect(current().states.p0).toEqual({ count: 6 })
  })

  it('keeps a change made before the saved layout arrived', async () => {
    const { send, current } = await setup()
    const fresh = { ...current(), restored: false }
    const update = makeUpdate({ registry: createRegistry(), defaultDocument: () => ({ version: documentVersion, layout: emptyLayout, states: {} }) })
    const changed = update(fresh, Message.OpenedPanel({ kind: 'notes', params: {} })).model
    const restored = update(changed, Message.Restored({ document: { version: documentVersion, layout: emptyLayout, states: {} }, notice: '' })).model
    expect(Object.keys(restored.layout.panels)).toEqual(['p0'])
    expect(restored.restored).toBe(true)
    expect(send).toBeDefined()
  })

  it('saves only the latest revision, after the layout was read', async () => {
    const { send, current, commands } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.SaveDue({ revision: 0 }))
    expect(commands()).not.toContain('SaveLayout')
    send(Message.SaveDue({ revision: current().revision }))
    expect(commands()).toContain('SaveLayout')
    send(Message.Saved({ revision: current().revision }))
    expect(current().saved).toBe(current().revision)
  })

  it('runs keyboard commands and group actions', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.Pressed({ command: 'splitRight' }))
    expect(current().layout.active).toBe('g3')
    send(Message.Pressed({ command: 'focusNext' }))
    expect(current().layout.active).toBe('g1')
    send(Message.Pressed({ command: 'maximize' }))
    expect(current().layout.maximized).toBe('g1')
    send(Message.ChoseGroupAction({ group: 'g3', action: 'float' }))
    expect(current().layout.floating.map(entry => entry.group)).toEqual(['g3'])
    send(Message.Pressed({ command: 'float' }))
    expect(current().layout.floating).toEqual([])
    send(Message.Pressed({ command: 'closeTab' }))
    expect(Object.keys(current().layout.panels)).toEqual(['p0'])
    send(Message.ResetLayout())
    expect(current().layout).toEqual(emptyLayout)
  })

  it('moves a floating group by the pointer, clamped inside the layout', async () => {
    const { send, current } = await setup()
    const layout = Layouts.movePanel(Layouts.openPanel(Layouts.openPanel(emptyLayout, { kind: 'notes' }), { kind: 'notes' }), {
      panel: 'p2',
      to: { _tag: 'Float', rect: { x: 0.1, y: 0.1, width: 0.4, height: 0.4 } },
    })
    send(Message.Restored({ document: { version: documentVersion, layout, states: {} }, notice: '' }))
    send(Message.PressedFloating({ group: 'g3', x: 100, y: 100 }))
    send(Message.PointerMoved({ x: 300, y: 2000, target: null, extent: 0, width: 1000, height: 1000 }))
    expect(current().layout.floating[0]?.rect).toEqual({ x: 0.30000000000000004, y: 0.6, width: 0.4, height: 0.4 })
  })

  /** Opens three Notes tabs in one group and shows A, then C: closing C goes back where the user was. */
  const closeBack = async (phone: boolean) => {
    const { send, current } = await setup()
    send(Message.ChangedViewport({ phone }))
    send(Message.OpenedPanel({ kind: 'notes', params: { topic: 'a' } }))
    send(Message.OpenedPanel({ kind: 'notes', params: { topic: 'b' } }))
    send(Message.OpenedPanel({ kind: 'notes', params: { topic: 'c' } }))
    const [a, b, c] = Object.keys(current().layout.panels)
    expect(current().layout.groups.g1?.panels).toEqual([a, b, c])
    send(Message.ActivatedTab({ panel: a ?? '' }))
    send(Message.ActivatedTab({ panel: c ?? '' }))
    send(Message.ClosedTab({ panel: c ?? '' }))
    return { shown: Layouts.activePanel(current().layout)?.id, a, b, current, send }
  }

  it('goes back to the panel shown before on a phone, and to the group neighbour on a desktop', async () => {
    const onPhone = await closeBack(true)
    expect(onPhone.shown, 'a phone goes back to the panel shown before C').toBe(onPhone.a)
    const onDesktop = await closeBack(false)
    expect(onDesktop.shown, "a desktop close picks the closed tab's neighbour").toBe(onDesktop.b)
  })

  it('closes every panel of a phone, down to an empty layout', async () => {
    const { send, current } = await setup()
    send(Message.ChangedViewport({ phone: true }))
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    for (const panel of Object.keys(current().layout.panels)) send(Message.ClosedTab({ panel }))
    expect(current().layout.root).toBeNull()
    expect(Object.keys(current().layout.panels)).toEqual([])
  })

  it('shows one panel alone in zen mode, holds the layout while it shows, and restores it on leaving', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.Pressed({ command: 'splitRight' }))
    const before = current().layout
    send(Message.Pressed({ command: 'zen' }))
    expect(current().zen, 'the focused panel').toBe(Layouts.activePanel(before)?.id)
    send(Message.Pressed({ command: 'splitDown' }))
    send(Message.Pressed({ command: 'closeTab' }))
    expect(current().layout, 'layout commands wait until zen is left').toBe(before)
    send(Message.Pressed({ command: 'zen' }))
    expect(current().zen).toBeNull()
    expect(current().layout).toBe(before)
  })

  it('leaves zen when its panel closes or another panel shows, and opens it on a chosen group', async () => {
    const { send, current } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.Pressed({ command: 'splitRight' }))
    const first = Layouts.activePanel(current().layout)?.id ?? ''
    send(Message.Pressed({ command: 'zen' }))
    expect(current().zen).toBe(first)
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    expect(current().zen, 'another panel shown leaves zen').toBeNull()
    send(Message.Pressed({ command: 'zen' }))
    send(Message.ClosedTab({ panel: current().zen ?? '' }))
    expect(current().zen, 'closing the shown panel leaves zen').toBeNull()
    send(Message.ChoseGroupAction({ group: 'g1', action: 'zen' }))
    expect(current().zen).toBe(current().layout.groups.g1?.active)
  })

  it('keeps slot item state per slot key, apart from panel states', async () => {
    const { send, current, registry } = await setup()
    const key = slotItemKey({ slot: 'statusbar.items', id: 'panels' })
    await registry.load(key)
    send(Message.OpenedPanel({ kind: 'notes', params: {} }))
    send(Message.GotBodyMessage({ instance: `${key}#default`, body: key, input: { panels: 1 }, message: { _tag: 'Noop' } }))
    send(Message.ClosedTab({ panel: 'p0' }))
    expect(Object.keys(current().states)).toEqual([`${key}#default`])
  })
})

describe('docks', () => {
  /** Notes in the left dock, a thread in the tree, the thread's group focused. */
  const docked = async () => {
    const harness = await setup()
    harness.send(Message.OpenedPanel({ kind: 'notes', params: {}, to: { _tag: 'Dock', side: 'left', index: 0 } }))
    harness.send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't1' }, to: { _tag: 'Root', edge: 'right' } }))
    return harness
  }

  it('collapses the dock when its shown rail item is clicked, and a press on a rail item never activates it', async () => {
    const { send, current } = await docked()
    send(Message.OpenedPanel({ kind: 'counter', params: {}, to: { _tag: 'Dock', side: 'left', index: 1 } }))
    expect(current().layout.groups.g1?.active).toBe('p4')
    send(Message.PressedTab({ panel: 'p0', x: 10, y: 10, button: 0 }))
    send(Message.PointerReleased())
    expect(current().layout.groups.g1?.active, 'the press leaves the shown item alone').toBe('p4')
    send(Message.ClickedRail({ panel: 'p0' }))
    expect(current().layout.groups.g1?.active).toBe('p0')
    expect(Layouts.docksOf(current().layout).left.collapsed).toBe(false)
    send(Message.ClickedRail({ panel: 'p0' }))
    expect(Layouts.docksOf(current().layout).left.collapsed).toBe(true)
    send(Message.ClickedRail({ panel: 'p4' }))
    expect(Layouts.docksOf(current().layout).left.collapsed, 'another item opens it again').toBe(false)
    send(Message.Pressed({ command: 'toggleLeft' }))
    expect(Layouts.docksOf(current().layout).left.collapsed).toBe(true)
  })

  it('drags a thread tab onto the rail and back into the tree', async () => {
    const { send, current } = await docked()
    send(Message.PressedTab({ panel: 'p2', x: 300, y: 10, button: 0 }))
    send(Message.PointerMoved({ x: 20, y: 80, target: { _tag: 'Dock', side: 'left', index: 1 }, extent: 0, width: 1000, height: 800 }))
    send(Message.PointerReleased())
    expect(current().layout.groups.g1?.panels).toEqual(['p0', 'p2'])
    expect(current().layout.root).toBeNull()
    send(Message.ChoseGroupAction({ group: 'g1', action: 'toMain' }))
    expect(current().layout.groups.g1?.panels).toEqual(['p0'])
    expect(current().layout.root?._tag).toBe('Leaf')
    send(Message.ChoseGroupAction({ group: 'g1', action: 'toRight' }))
    expect(Layouts.docksOf(current().layout).left.group).toBeNull()
    expect(Layouts.docksOf(current().layout).right.group).not.toBeNull()
  })

  it("opens a panel in the main area while the sidebar has focus, and replaces the main area's panel, not the sidebar's", async () => {
    const { send, current } = await docked()
    send(Message.FocusedGroup({ group: 'g1' }))
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't2' } }))
    expect(current().layout.groups.g1?.panels, 'the sidebar keeps its own tabs').toEqual(['p0'])
    expect(current().layout.groups.g3?.panels).toEqual(['p2', 'p4'])
    send(Message.FocusedGroup({ group: 'g1' }))
    send(Message.OpenedPanel({ kind: 'thread', params: { threadId: 't3' }, replace: true }))
    expect(current().layout.panels.p4?.params).toEqual({ threadId: 't3' })
  })

  it('reloads a body a plugin reload cleared, instead of leaving its panel on Loading…', async () => {
    const { send, registry, current, commands } = await setup()
    const key = slotItemKey({ slot: 'statusbar.items', id: 'panels' })
    send(Message.ShownBody({ key }))
    send(Message.LoadedBody({ key }))
    expect(current().loaded).toContain(key)
    // A generation reload re-registers the slot item, which drops its code from the registry.
    registry.registerSlotItem({ slot: 'statusbar.items', id: 'panels', body: () => Promise.resolve(statusBody) })
    expect(registry.loaded(key)).toBeUndefined()
    send(Message.ChangedKinds({ version: registry.version() }))
    expect(current().loaded, 'the dropped code is forgotten').not.toContain(key)
    send(Message.ShownBody({ key }))
    expect(commands(), 'the placeholder asks for the code again').toContain('LoadBody')
  })

  it('resizes a dock by pointer from the press width, restores it on cancel, and nudges it by keyboard', async () => {
    const { send, current } = await docked()
    send(Message.PressedDockSplitter({ side: 'left', x: 264, y: 100 }))
    send(Message.PointerMoved({ x: 364, y: 100, target: null, extent: 0, width: 1000, height: 800 }))
    expect(Layouts.docksOf(current().layout).left.width).toBe(364)
    send(Message.GestureCancelled())
    expect(Layouts.docksOf(current().layout).left.width).toBe(264)
    send(Message.NudgedDock({ side: 'left', delta: 16 }))
    expect(Layouts.docksOf(current().layout).left.width).toBe(280)
  })
})

describe('tab keyboard', () => {
  /**
   * Two Notes tabs, the first shown and the second only holding the keyboard: `role=tab` is a button, so Enter or
   * Space on the focused tab shows it. A tab that answers only the pointer and the arrow keys leaves the first
   * tab's body up.
   */
  const showOnKey = async (key: string) => {
    const { send, current, registry, update } = await setup()
    send(Message.OpenedPanel({ kind: 'notes', params: { topic: 'a' } }))
    send(Message.OpenedPanel({ kind: 'notes', params: { topic: 'b' } }))
    const [first, second] = Object.keys(current().layout.panels)
    send(Message.ActivatedTab({ panel: first ?? '' }))
    const tab = (panel: string) => Scene.selector(`[data-wb-tab="${panel}"]`)
    const view = makeView(registry)
    // Bodies kept from a saved layout: no mount to start, so the scene is only about the key.
    const model = { ...current(), loaded: ['notes'], states: { [first ?? '']: { text: 'a' }, [second ?? '']: { text: 'b' } } }
    Scene.scene(
      { update, view: (state, h) => view(state, {}, h) },
      Scene.given(model),
      Scene.expect(tab(first ?? '')).toHaveAttr('aria-selected', 'true'),
      Scene.expect(tab(second ?? '')).toHaveAttr('aria-selected', 'false'),
      Scene.keydown(tab(second ?? ''), key),
      Scene.expectHandled(),
      Scene.Command.resolve(FocusSelector, Message.FocusedElement()),
      Scene.expect(tab(second ?? '')).toHaveAttr('aria-selected', 'true'),
      Scene.expect(tab(first ?? '')).toHaveAttr('aria-selected', 'false'),
    )
  }

  it('shows the focused tab on Enter', () => showOnKey('Enter'))

  it('shows the focused tab on Space', () => showOnKey(' '))
})
