// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import type { IslandParams } from '@notrecode/web-plugin'
import { type DropTarget, layoutProblem, type LayoutDocument, Layouts } from '@notrecode/runtime-contracts/layout'
import { emptyDocument, registerDemoKinds } from './ui-host.ts'
import { createRegistry } from '../src/ui/body.ts'
import { LayoutMessage, type LayoutModel } from '../src/ui/model.ts'
import { makeLayoutPart } from '../src/ui/update.ts'

const setup = async (defaultDocument: () => LayoutDocument = emptyDocument) => {
  const registry = createRegistry<IslandParams>()
  registerDemoKinds(registry)
  registry.registerKind({ id: 'keyless', title: 'Keyless', multiple: true })
  await registry.load('notes')
  const part = makeLayoutPart({ registry, defaultDocument })
  let model: LayoutModel = { ...part.layoutInit().model, restored: true }
  const send = (message: LayoutMessage) => {
    model = part.layoutUpdate(model, message).model
    expect(layoutProblem(model.layout)).toBeUndefined()
  }
  const panelOf = (threadId: string) => Object.values(model.layout.panels).find(panel => panel.params['threadId'] === threadId)?.id ?? ''
  const list = () => Object.values(model.layout.panels).find(panel => panel.kind === 'notes')?.id ?? ''
  const groupOf = (panel: string) => Layouts.groupOf(model.layout, panel)?.id ?? ''
  const press = (threadId: string, flags: Record<string, boolean> = { besideSameKind: true }, instance = list()) => {
    send(LayoutMessage.PressedGroup({ group: groupOf(instance), opens: -1 }))
    send(LayoutMessage.BodyEmitted({ instance, body: 'notes', event: { _tag: 'OpenPanel', kind: 'thread', params: { threadId }, ...flags } }))
  }
  const move = (panel: string, to: DropTarget) => send(LayoutMessage.MovedPanel({ panel, to }))
  const columns = () => {
    const shown = new Map<string, Array<string>>()
    for (const panel of Layouts.panelOrder(model.layout)) {
      const name = panel.kind === 'notes' ? 'list' : String(panel.params['threadId'])
      shown.set(groupOf(panel.id), [...(shown.get(groupOf(panel.id)) ?? []), name])
    }
    return [...shown.values()]
  }
  const front = () => Layouts.activePanel(model.layout)?.params['threadId']
  return { send, press, move, columns, front, list, panelOf, groupOf, current: () => model }
}

const listed = async (defaultDocument?: () => LayoutDocument) => {
  const layout = await setup(defaultDocument)
  layout.send(LayoutMessage.OpenedPanel({ kind: 'notes', params: {} }))
  return layout
}

describe('a panel opened beside the open ones of its kind', () => {
  it('splits for the first one, then adds tabs to that column, and only shows one already open', async () => {
    const { press, columns, front, current, list, groupOf } = await listed()
    press('a')
    expect(columns()).toEqual([['list'], ['a']])
    press('b')
    press('c')
    expect(columns()).toEqual([['list'], ['a', 'b', 'c']])
    expect(front()).toBe('c')
    press('a')
    expect(columns(), 'shown where it is, neither moved nor doubled').toEqual([['list'], ['a', 'b', 'c']])
    expect(front()).toBe('a')
    expect(current().layout.groups[groupOf(list())]?.active, 'the list stays in view').toBe(list())
  })

  it('leaves a plain `beside` as it was: a column each, also for one already open', async () => {
    const { press, columns } = await listed()
    press('a', { beside: true })
    press('b', { beside: true })
    expect(columns()).toEqual([['list'], ['b'], ['a']])
    press('a', { beside: true })
    expect(columns()).toEqual([['list'], ['a'], ['b']])
  })

  it('keeps the focus where it was when a background open splits, then adds the next one there', async () => {
    const { send, columns, current, list, panelOf, groupOf } = await listed()
    const listGroup = groupOf(list())
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'a' }, background: true, beside: true, besideSameKind: list() }))
    expect(columns()).toEqual([['list'], ['a']])
    expect(current().layout.active).toBe(listGroup)
    send(
      LayoutMessage.OpenedPanel({
        kind: 'thread',
        params: { threadId: 'b' },
        background: true,
        beside: true,
        besideSameKind: list(),
      }),
    )
    expect(columns()).toEqual([['list'], ['a', 'b']])
    expect(groupOf(panelOf('a'))).toBe(groupOf(panelOf('b')))
    expect(current().layout.groups[groupOf(panelOf('a'))]?.active).toBe(panelOf('a'))
    expect(current().layout.active).toBe(listGroup)
  })

  it('splits from the group of the opener before a late press focuses it', async () => {
    const { send, current, list, panelOf, groupOf } = await listed()
    const listGroup = groupOf(list())
    send(LayoutMessage.OpenedPanel({ kind: 'counter', params: {}, to: { _tag: 'Edge', group: listGroup, edge: 'right' } }))
    const other = Object.values(current().layout.panels).find(panel => panel.kind === 'counter')?.id ?? ''
    const otherGroup = groupOf(other)
    expect(current().layout.active).toBe(otherGroup)
    const opens = current().opens
    send(
      LayoutMessage.BodyEmitted({
        instance: list(),
        body: 'notes',
        event: { _tag: 'OpenPanel', kind: 'thread', params: { threadId: 'a' }, besideSameKind: true },
      }),
    )
    const aGroup = groupOf(panelOf('a'))
    expect(Layouts.mainGroups(current().layout)).toEqual([listGroup, aGroup, otherGroup])
    send(LayoutMessage.PressedGroup({ group: listGroup, opens }))
    expect(current().layout.active).toBe(aGroup)
  })

  it('does not open a detail into the sidebar group of a view hidden from its rail', async () => {
    const { send, press, move, current, list, panelOf, groupOf } = await listed()
    press('a')
    move(panelOf('a'), { _tag: 'Dock', side: 'right', index: 0 })
    send(LayoutMessage.EditedRail({ edit: { _tag: 'SetHidden', panel: panelOf('a'), hidden: true } }))
    press('b')
    const listGroup = groupOf(list())
    expect(groupOf(panelOf('b'))).not.toBe(listGroup)
    expect(groupOf(panelOf('b'))).not.toBe(groupOf(panelOf('a')))
    expect(Layouts.mainGroups(current().layout)).toContain(groupOf(panelOf('b')))
    expect(current().layout.groups[groupOf(panelOf('b'))]?.panels).toEqual([panelOf('b')])
    expect(current().layout.groups[listGroup]?.active).toBe(list())
  })

  it('keeps `besideSameKind` on a background open from an island', async () => {
    const { press, columns, current, list, panelOf, groupOf } = await listed()
    const listGroup = groupOf(list())
    press('a', { background: true, besideSameKind: true })
    expect(columns()).toEqual([['list'], ['a']])
    expect(current().layout.active).toBe(listGroup)
    press('b', { background: true, besideSameKind: true })
    expect(columns()).toEqual([['list'], ['a', 'b']])
    expect(current().layout.groups[groupOf(panelOf('a'))]?.active).toBe(panelOf('a'))
    expect(current().layout.active).toBe(listGroup)

    const alone = await listed()
    alone.press('c', { background: true })
    expect(alone.columns()).toEqual([['list', 'c']])
    expect(alone.current().layout.groups[alone.groupOf(alone.list())]?.active).toBe(alone.list())
  })

  it('shows the one keyless view already in a sidebar when opened beside its kind', async () => {
    const { send, current, list, groupOf } = await listed()
    send(LayoutMessage.OpenedPanel({ kind: 'keyless', params: {}, to: { _tag: 'Dock', side: 'right', index: 0 } }))
    const panels = () => Object.values(current().layout.panels).filter(panel => panel.kind === 'keyless')
    const existing = panels()[0]?.id ?? ''
    const sidebarGroup = groupOf(existing)
    expect(panels()).toHaveLength(1)
    send(LayoutMessage.PressedGroup({ group: groupOf(list()), opens: -1 }))
    send(LayoutMessage.OpenedPanel({ kind: 'keyless', params: {}, beside: true, besideSameKind: list() }))
    expect(panels()).toHaveLength(1)
    expect(current().layout.groups[sidebarGroup]?.active).toBe(existing)
    send(LayoutMessage.OpenedPanel({ kind: 'keyless', params: {}, beside: true, besideSameKind: list() }))
    expect(panels()).toHaveLength(1)
    expect(current().layout.groups[sidebarGroup]?.active).toBe(existing)
  })

  it('shows the sidebar keyless view instead of moving a named keyless view into it', async () => {
    const { send, current, list, groupOf } = await listed()
    send(LayoutMessage.OpenedPanel({ kind: 'keyless', params: {} }))
    const keyless = () => Object.values(current().layout.panels).filter(panel => panel.kind === 'keyless')
    const a = keyless()[0]?.id ?? ''
    send(LayoutMessage.OpenedPanel({ kind: 'keyless', params: {}, to: { _tag: 'Dock', side: 'right', index: 0 } }))
    const b = keyless().find(panel => panel.id !== a)?.id ?? ''
    const listGroup = groupOf(list())
    const sidebarGroup = groupOf(b)
    send(LayoutMessage.ActivatedTab({ panel: list() }))
    send(LayoutMessage.OpenedPanel({ kind: 'keyless', params: {}, panel: a, beside: true, besideSameKind: list() }))
    expect(current().layout.groups[sidebarGroup]?.panels).toEqual([b])
    expect(current().layout.groups[sidebarGroup]?.active).toBe(b)
    expect(groupOf(a)).toBe(listGroup)
    expect(current().layout.groups[listGroup]?.active).toBe(list())
  })

  it('adds a tab per thread in a sidebar for a keyed kind', async () => {
    const { send, current, list, panelOf, groupOf } = await listed()
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'a' }, to: { _tag: 'Dock', side: 'right', index: 0 } }))
    const sidebarGroup = groupOf(panelOf('a'))
    send(LayoutMessage.PressedGroup({ group: groupOf(list()), opens: -1 }))
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'a' }, beside: true, besideSameKind: list() }))
    expect(current().layout.groups[sidebarGroup]?.panels).toEqual([panelOf('a')])
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'b' }, beside: true, besideSameKind: list() }))
    expect(current().layout.groups[sidebarGroup]?.panels).toEqual([panelOf('a'), panelOf('b')])
  })

  it('wins over `beside`, which an older page falls back to', async () => {
    const { press, columns } = await listed()
    press('a', { beside: true, besideSameKind: true })
    press('b', { beside: true, besideSameKind: true })
    expect(columns()).toEqual([['list'], ['a', 'b']])
  })

  it('follows the place the person moved the column to: a sidebar or a floating group', async () => {
    const docked = await listed()
    docked.press('a')
    docked.move(docked.panelOf('a'), { _tag: 'Dock', side: 'right', index: 0 })
    docked.press('b')
    expect(docked.groupOf(docked.panelOf('b'))).toBe(docked.groupOf(docked.panelOf('a')))
    expect(Layouts.dockOf(docked.current().layout, docked.groupOf(docked.panelOf('b')))).toBe('right')

    const floating = await listed()
    floating.press('a')
    floating.send(LayoutMessage.PressedGroup({ group: floating.groupOf(floating.panelOf('a')), opens: -1 }))
    floating.move(floating.panelOf('a'), { _tag: 'Float', rect: { x: 0.5, y: 0.1, width: 0.4, height: 0.5 } })
    floating.press('b')
    expect(floating.groupOf(floating.panelOf('b'))).toBe(floating.groupOf(floating.panelOf('a')))
    expect(Layouts.isFloating(floating.current().layout, floating.groupOf(floating.panelOf('b')))).toBe(true)
  })

  it('opens the first details of a floating list in the main area when it is empty', async () => {
    const { press, move, current, list, panelOf, groupOf } = await listed()
    move(list(), { _tag: 'Float', rect: { x: 0.5, y: 0.1, width: 0.4, height: 0.5 } })
    expect(Layouts.mainGroups(current().layout)).toEqual([])
    press('a')
    press('b')
    expect(groupOf(panelOf('a'))).toBe(groupOf(panelOf('b')))
    expect(groupOf(panelOf('a'))).not.toBe(groupOf(list()))
    expect(Layouts.mainGroups(current().layout)).toEqual([groupOf(panelOf('a'))])
    expect(current().layout.groups[groupOf(list())]?.active).toBe(list())
  })

  it('opens the first details of a floating list in the main column when another panel is there', async () => {
    const { send, press, move, current, list, panelOf, groupOf } = await listed()
    send(LayoutMessage.OpenedPanel({ kind: 'counter', params: {}, to: { _tag: 'Edge', group: groupOf(list()), edge: 'right' } }))
    move(list(), { _tag: 'Float', rect: { x: 0.5, y: 0.1, width: 0.4, height: 0.5 } })
    expect(Layouts.mainGroups(current().layout)).toHaveLength(1)
    press('a')
    press('b')
    expect(groupOf(panelOf('a'))).toBe(groupOf(panelOf('b')))
    expect(groupOf(panelOf('a'))).not.toBe(groupOf(list()))
    expect(Layouts.mainGroups(current().layout)).toContain(groupOf(panelOf('a')))
    expect(current().layout.groups[groupOf(list())]?.active).toBe(list())
  })

  it('opens the first details of a bottom-panel list in the main area', async () => {
    const { press, move, current, list, panelOf, groupOf } = await listed()
    move(list(), { _tag: 'Bottom', index: 0 })
    expect(Layouts.mainGroups(current().layout)).toEqual([])
    press('a')
    press('b')
    expect(groupOf(panelOf('a'))).toBe(groupOf(panelOf('b')))
    expect(groupOf(panelOf('a'))).not.toBe(groupOf(list()))
    expect(Layouts.mainGroups(current().layout)).toEqual([groupOf(panelOf('a'))])
    expect(current().layout.groups[groupOf(list())]?.active).toBe(list())
  })

  it('restores a maximized bottom panel when besideSameKind opens a main-area detail', async () => {
    const { send, press, move, current, list, panelOf, groupOf, front } = await listed()
    move(list(), { _tag: 'Bottom', index: 0 })
    send(LayoutMessage.MaximizedBottom())
    expect(Layouts.bottomOf(current().layout)).toMatchObject({ collapsed: false, maximized: true })
    press('a')
    expect(Layouts.bottomOf(current().layout)).toMatchObject({ collapsed: false, maximized: false })
    expect(Layouts.bottomOf(current().layout).group).toBe(groupOf(list()))
    expect(current().layout.groups[groupOf(list())]?.active).toBe(list())
    expect(Layouts.mainGroups(current().layout)).toContain(groupOf(panelOf('a')))
    expect(current().layout.active).toBe(groupOf(panelOf('a')))
    expect(front()).toBe('a')
  })

  it('restores a maximized bottom panel when besideSameKind moves a detail out of it', async () => {
    const { send, press, move, current, list, panelOf, groupOf, front } = await listed()
    move(list(), { _tag: 'Bottom', index: 0 })
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'a' }, to: { _tag: 'Bottom', index: 1 } }))
    send(LayoutMessage.ActivatedTab({ panel: list() }))
    send(LayoutMessage.MaximizedBottom())
    expect(Layouts.bottomOf(current().layout)).toMatchObject({ collapsed: false, maximized: true })
    expect(groupOf(panelOf('a'))).toBe(groupOf(list()))
    press('a')
    expect(Layouts.bottomOf(current().layout)).toMatchObject({ collapsed: false, maximized: false })
    expect(Layouts.bottomOf(current().layout).group).toBe(groupOf(list()))
    expect(current().layout.groups[groupOf(list())]?.active).toBe(list())
    expect(groupOf(panelOf('a'))).not.toBe(groupOf(list()))
    expect(Layouts.mainGroups(current().layout)).toContain(groupOf(panelOf('a')))
    expect(current().layout.active).toBe(groupOf(panelOf('a')))
    expect(front()).toBe('a')
  })

  it('keeps a maximized bottom panel when a background open asks beside its kind', async () => {
    const { send, press, move, current, list, panelOf, groupOf } = await listed()
    move(list(), { _tag: 'Bottom', index: 0 })
    send(LayoutMessage.MaximizedBottom())
    press('a', { background: true, besideSameKind: true })
    expect(Layouts.bottomOf(current().layout).maximized).toBe(true)
    expect(Layouts.mainGroups(current().layout)).toContain(groupOf(panelOf('a')))
  })

  it('joins the column shown last when several hold the kind, and the first one after a reload', async () => {
    const layout = await listed()
    layout.press('a')
    layout.press('b', { beside: true })
    expect(layout.columns()).toEqual([['list'], ['b'], ['a']])
    layout.send(LayoutMessage.ActivatedTab({ panel: layout.panelOf('a') }))
    layout.press('c')
    expect(layout.columns()).toEqual([['list'], ['b'], ['a', 'c']])

    layout.send(LayoutMessage.FocusedGroup({ group: layout.groupOf(layout.list()) }))
    const saved: LayoutDocument = { ...emptyDocument(), layout: layout.current().layout }
    const reloaded = await setup(() => saved)
    reloaded.press('d')
    expect(reloaded.columns()).toEqual([['list'], ['b', 'd'], ['a', 'c']])
  })

  it('opens a detail from a detail in the column of the opener after a reload', async () => {
    const layout = await listed()
    layout.press('a', { beside: true })
    layout.press('b', { beside: true }, layout.panelOf('a'))
    expect(layout.columns()).toEqual([['list'], ['a'], ['b']])
    layout.send(LayoutMessage.ActivatedTab({ panel: layout.panelOf('b') }))
    const saved: LayoutDocument = { ...emptyDocument(), layout: layout.current().layout }
    const reloaded = await setup(() => saved)
    expect(reloaded.front()).toBe('b')
    reloaded.press('c', { besideSameKind: true }, reloaded.panelOf('b'))
    expect(reloaded.columns()).toEqual([['list'], ['a'], ['b', 'c']])
  })

  it('evicts the oldest detail, not the list, when the main area grows past maxTabs after a reload', async () => {
    const layout = await listed()
    for (const threadId of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) layout.press(threadId)
    expect(layout.columns()).toEqual([['list'], ['a', 'b', 'c', 'd', 'e', 'f', 'g']])
    layout.send(LayoutMessage.FocusedGroup({ group: layout.groupOf(layout.list()) }))
    const saved: LayoutDocument = { ...emptyDocument(), layout: layout.current().layout }
    const reloaded = await setup(() => saved)
    reloaded.press('h')
    expect(reloaded.current().layout.panels[reloaded.list()]).toBeDefined()
    expect(reloaded.current().layout.groups[reloaded.groupOf(reloaded.list())]?.active).toBe(reloaded.list())
    expect(reloaded.front()).toBe('h')
    expect(reloaded.columns()).toEqual([['list'], ['b', 'c', 'd', 'e', 'f', 'g', 'h']])
    const main = new Set(Layouts.mainGroups(reloaded.current().layout).flatMap(group => reloaded.current().layout.groups[group]?.panels ?? []))
    expect(main.size).toBe(8)
  })

  it('opens the next detail in the column of the opener while another column has focus', async () => {
    const { send, press, current, columns, panelOf, groupOf } = await listed()
    press('a')
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'b' }, to: { _tag: 'Edge', group: groupOf(panelOf('a')), edge: 'right' } }))
    send(LayoutMessage.ActivatedTab({ panel: panelOf('a') }))
    expect(current().layout.active).toBe(groupOf(panelOf('a')))
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'c' }, besideSameKind: panelOf('b') }))
    expect(groupOf(panelOf('c'))).toBe(groupOf(panelOf('b')))
    expect(columns()).toEqual([['list'], ['a'], ['b', 'c']])
  })

  it('moves a detail open over the list out to the column of details, or to a split when there is none', async () => {
    const { send, press, columns, front, current, list, groupOf } = await listed()
    const link = (threadId: string) => {
      send(LayoutMessage.PressedGroup({ group: groupOf(list()), opens: -1 }))
      send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId } }))
      send(LayoutMessage.ActivatedTab({ panel: list() }))
    }
    link('a')
    expect(columns()).toEqual([['list', 'a']])
    press('a')
    expect(columns(), 'no column of details yet').toEqual([['list'], ['a']])
    link('b')
    expect(columns()).toEqual([['list', 'b'], ['a']])
    press('b')
    expect(columns(), 'one column of details').toEqual([['list'], ['a', 'b']])
    expect(front()).toBe('b')
    expect(current().layout.groups[groupOf(list())]?.active, 'the list stays in view').toBe(list())
  })

  it('moves a detail out of the sidebar it shares with the list when the main area is empty', async () => {
    const { send, press, move, current, front, list, panelOf, groupOf } = await listed()
    move(list(), { _tag: 'Dock', side: 'left', index: 0 })
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'a' }, to: { _tag: 'Dock', side: 'left', index: 1 } }))
    send(LayoutMessage.ActivatedTab({ panel: list() }))
    expect(Layouts.mainGroups(current().layout)).toEqual([])
    press('a')
    expect(Layouts.dockOf(current().layout, groupOf(panelOf('a')))).toBeUndefined()
    expect(front()).toBe('a')
    expect(current().layout.groups[groupOf(list())]?.active, 'the list stays in view').toBe(list())
  })

  it('moves a detail named by its id out as well', async () => {
    const { send, columns, panelOf, list } = await listed()
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'a' } }))
    send(LayoutMessage.ActivatedTab({ panel: list() }))
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'b' }, panel: panelOf('a'), beside: true, besideSameKind: list() }))
    expect(columns()).toEqual([['list'], ['b']])
  })

  it('shows the panel already showing the named detail when the named panel shows another', async () => {
    const { send, front, list, panelOf, groupOf } = await listed()
    const listGroup = groupOf(list())
    send(LayoutMessage.PressedGroup({ group: listGroup, opens: -1 }))
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'y' } }))
    const y = panelOf('y')
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'x' }, to: { _tag: 'Edge', group: groupOf(y), edge: 'right' } }))
    const x = panelOf('x')
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'z' }, to: { _tag: 'Edge', group: groupOf(x), edge: 'right' } }))
    const z = panelOf('z')
    const xGroup = groupOf(x)
    const zGroup = groupOf(z)
    send(LayoutMessage.ActivatedTab({ panel: list() }))
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'x' }, panel: y, beside: true, besideSameKind: list() }))
    expect(groupOf(y)).toBe(listGroup)
    expect(groupOf(x)).toBe(xGroup)
    expect(groupOf(x)).not.toBe(zGroup)
    expect(groupOf(z)).toBe(zGroup)
    expect(front()).toBe('x')
  })

  it('moves the panel already showing the named detail out of the list when the named panel shows another', async () => {
    const { send, press, front, current, list, panelOf, groupOf } = await listed()
    press('y', { beside: true })
    send(LayoutMessage.PressedGroup({ group: groupOf(list()), opens: -1 }))
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'x' } }))
    const p = panelOf('y')
    const q = panelOf('x')
    const listGroup = groupOf(list())
    expect(groupOf(q)).toBe(listGroup)
    expect(groupOf(p)).not.toBe(listGroup)
    send(LayoutMessage.ActivatedTab({ panel: list() }))
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'x' }, panel: p, beside: true, besideSameKind: list() }))
    expect(groupOf(q)).toBe(groupOf(p))
    expect(groupOf(q)).not.toBe(listGroup)
    expect(current().layout.groups[listGroup]?.active).toBe(list())
    expect(front()).toBe('x')
  })

  it('never joins a different detail open over the list, and a detail opens the next one in its own column', async () => {
    const { send, press, columns, panelOf, list } = await listed()
    send(LayoutMessage.OpenedPanel({ kind: 'thread', params: { threadId: 'linked' } }))
    expect(columns()).toEqual([['list', 'linked']])
    send(LayoutMessage.ActivatedTab({ panel: list() }))
    press('a')
    expect(columns()).toEqual([['list', 'linked'], ['a']])
    send(LayoutMessage.ActivatedTab({ panel: panelOf('linked') }))
    send(LayoutMessage.ActivatedTab({ panel: panelOf('a') }))
    press('b', { besideSameKind: true }, panelOf('linked'))
    expect(columns()).toEqual([['list', 'linked', 'b'], ['a']])
  })

  it('opens in place on a phone, which shows one panel', async () => {
    const { send, press, columns, front } = await listed()
    send(LayoutMessage.ChangedViewport({ phone: true }))
    press('a')
    press('b')
    expect(columns()).toEqual([['list', 'a', 'b']])
    press('a')
    expect(front()).toBe('a')
  })
})
