import { Schema } from 'effect'
import { Layouts } from './ops.ts'
import { Rail, type RailEntry } from './rail.ts'
import { type DockSide, DockSide as DockSideSchema, type Layout, PanelId, type RailFolder } from './schema.ts'

/**
 * The rail's own edits, as data: what Organize rail, a folder's menu, a drop and an agent ask of a dock's rail. Each is
 * one page command (`rail.*`), so a click, a key and a tool call run the same edit. A folder is named by its id
 * (`f<n>`, `layout.docks.<side>.folders`); a view by its panel id.
 */
const FolderId = Schema.NonEmptyString

export const RailEdit = Schema.Union([
  /** `panel` joins `onto` (a view or a folder) in a folder, as a drop on a rail item's centre does. */
  Schema.TaggedStruct('Fold', { panel: PanelId, onto: Schema.NonEmptyString }),
  /** A new folder, empty until views are dropped in (DSH's New sidebar folder), or holding `panels`. */
  Schema.TaggedStruct('CreateFolder', { side: DockSideSchema, name: Schema.String, panels: Schema.optionalKey(Schema.Array(PanelId)) }),
  Schema.TaggedStruct('RenameFolder', { folder: FolderId, name: Schema.String }),
  /** The folder goes; its views stay on the rail where it was. */
  Schema.TaggedStruct('DeleteFolder', { folder: FolderId }),
  Schema.TaggedStruct('RemoveFromFolder', { panel: PanelId }),
  /** A view or a folder (`item`) moves to `index` among the rail's items, hidden ones counted. */
  Schema.TaggedStruct('Reorder', { item: Schema.NonEmptyString, index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  Schema.TaggedStruct('SetHidden', { panel: PanelId, hidden: Schema.Boolean }),
  /** No folders, nothing hidden: the rail is the dock's tabs again. */
  Schema.TaggedStruct('Reset', { side: DockSideSchema }),
])
export type RailEdit = typeof RailEdit.Type

const sides: ReadonlyArray<DockSide> = ['left', 'right']

const groupPanels = (layout: Layout, side: DockSide): ReadonlyArray<string> => {
  const group = Layouts.docksOf(layout)[side].group
  return group === null ? [] : (layout.groups[group]?.panels ?? [])
}

/** The side whose rail holds `item`: a tab of its group or one of its folders. */
const sideOf = (layout: Layout, item: string): DockSide | undefined =>
  sides.find(side => groupPanels(layout, side).includes(item) || Rail.foldersOf(Layouts.docksOf(layout)[side]).some(folder => folder.id === item))

/** What a dock's rail draws (`hidden: 'skip'`) or lists for Organize rail (`'keep'`). */
const entries = (layout: Layout, options: { readonly side: DockSide; readonly hidden: 'skip' | 'keep' }): ReadonlyArray<RailEntry> =>
  Rail.entries(Layouts.docksOf(layout)[options.side], groupPanels(layout, options.side), { hidden: options.hidden })

const withFolders = (layout: Layout, side: DockSide, folders: ReadonlyArray<RailFolder>): Layout => {
  const docks = Layouts.docksOf(layout)
  return { ...layout, docks: { ...docks, [side]: Rail.withRail(docks[side], { folders, hidden: Rail.hiddenOf(docks[side]) }) } }
}

/** Writes a new tab order for a dock's group: same tabs, same shown tab. */
const withOrder = (layout: Layout, side: DockSide, order: ReadonlyArray<string>): Layout => {
  const id = Layouts.docksOf(layout)[side].group
  const group = id === null ? undefined : layout.groups[id]
  const [first, ...rest] = order
  if (group === undefined || first === undefined || order.join() === group.panels.join()) return layout
  return { ...layout, groups: { ...layout.groups, [group.id]: { ...group, panels: [first, ...rest] } } }
}

const reorder = (layout: Layout, edit: Extract<RailEdit, { _tag: 'Reorder' }>): Layout => {
  const side = sideOf(layout, edit.item)
  if (side === undefined) return layout
  const listed = entries(layout, { side, hidden: 'keep' })
  const from = listed.findIndex(entry => (entry._tag === 'Panel' ? entry.panel : entry.folder.id) === edit.item)
  const moved = listed[from]
  if (moved === undefined) return layout
  const others = listed.filter((_, index) => index !== from)
  const at = Math.min(edit.index, others.length)
  return withOrder(layout, side, Rail.orderOf([...others.slice(0, at), moved, ...others.slice(at)], groupPanels(layout, side)))
}

const removeFromFolder = (layout: Layout, panel: string): Layout => {
  const side = sideOf(layout, panel)
  const dock = side === undefined ? undefined : Layouts.docksOf(layout)[side]
  const folder = dock === undefined ? undefined : Rail.folderOf(dock, panel)
  if (side === undefined || dock === undefined || folder === undefined) return layout
  // The view stands alone right after the folder's other views, where the tile is.
  const order = groupPanels(layout, side).filter(id => id !== panel)
  const last = order.findLastIndex(id => folder.panels.includes(id))
  const placed = withOrder(layout, side, [...order.slice(0, last + 1), panel, ...order.slice(last + 1)])
  return { ...placed, docks: { ...Layouts.docksOf(placed), [side]: Rail.withoutPanel(dock, panel) } }
}

/** Applies one rail edit; an edit naming nothing the layout holds, or changing nothing, returns the same layout. */
const apply = (layout: Layout, edit: RailEdit): Layout => {
  switch (edit._tag) {
    case 'Fold': {
      const side = sideOf(layout, edit.onto)
      return side === undefined ? layout : Layouts.movePanel(layout, { panel: edit.panel, to: { _tag: 'Folder', side, onto: edit.onto } })
    }
    case 'CreateFolder': {
      const dock = Layouts.docksOf(layout)[edit.side]
      const members = (edit.panels ?? []).filter(panel => groupPanels(layout, edit.side).includes(panel))
      if (dock.group === null) return layout
      const lifted = members.reduce(
        (next, panel) => ({ ...next, docks: { ...Layouts.docksOf(next), [edit.side]: Rail.withoutPanel(Layouts.docksOf(next)[edit.side], panel) } }),
        layout,
      )
      const folder = { id: `f${layout.seq}`, name: edit.name.trim(), panels: members }
      const created = withFolders({ ...lifted, seq: layout.seq + 1 }, edit.side, [...Rail.foldersOf(Layouts.docksOf(lifted)[edit.side]), folder])
      // Its members side by side, where the earliest of them was.
      const order = groupPanels(created, edit.side)
      const at = members.length === 0 ? order.length : order.findIndex(panel => members.includes(panel))
      const others = (panels: ReadonlyArray<string>) => panels.filter(panel => !members.includes(panel))
      return withOrder(created, edit.side, [...others(order.slice(0, at)), ...members, ...others(order.slice(at))])
    }
    case 'RenameFolder': {
      const side = sideOf(layout, edit.folder)
      if (side === undefined) return layout
      const folders = Rail.foldersOf(Layouts.docksOf(layout)[side])
      const name = edit.name.trim()
      if (folders.find(folder => folder.id === edit.folder)?.name === name) return layout
      return withFolders(layout, side, folders.map(folder => (folder.id === edit.folder ? { ...folder, name } : folder)))
    }
    case 'DeleteFolder': {
      const side = sideOf(layout, edit.folder)
      if (side === undefined) return layout
      return withFolders(layout, side, Rail.foldersOf(Layouts.docksOf(layout)[side]).filter(folder => folder.id !== edit.folder))
    }
    case 'RemoveFromFolder':
      return removeFromFolder(layout, edit.panel)
    case 'Reorder':
      return reorder(layout, edit)
    case 'SetHidden': {
      const side = sideOf(layout, edit.panel)
      if (side === undefined) return layout
      const dock = Layouts.docksOf(layout)[side]
      const hidden = Rail.hiddenOf(dock)
      if (hidden.includes(edit.panel) === edit.hidden) return layout
      const next = edit.hidden ? [...hidden, edit.panel] : hidden.filter(panel => panel !== edit.panel)
      return { ...layout, docks: { ...Layouts.docksOf(layout), [side]: Rail.withRail(dock, { folders: Rail.foldersOf(dock), hidden: next }) } }
    }
    case 'Reset': {
      const dock = Layouts.docksOf(layout)[edit.side]
      if (dock.folders === undefined && dock.hidden === undefined) return layout
      return { ...layout, docks: { ...Layouts.docksOf(layout), [edit.side]: Rail.withRail(dock, { folders: [], hidden: [] }) } }
    }
  }
}

/** The rail edits and what a rail draws: pure, each returns a valid layout, the same object for a no-op. */
export class Rails {
  static readonly entries = entries
  static readonly sideOf = sideOf
  static readonly apply = apply
}
