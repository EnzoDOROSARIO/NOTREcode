import { Schema } from 'effect'

/**
 * The page's slot tree as the Inspect panel sees it: every `data-ui-item` wrapper in document order, with the item it
 * sits in. Borrowed from the devtools' markup view (Chrome Elements, Firefox Inspector): breadcrumbs of ancestors, only
 * the selected path expanded, ↑/↓ over the visible rows, ← to the parent and → to the first child.
 */

export const SlotNode = Schema.Struct({
  /** The wrapper's position in document order: two panels drawing the same region keep apart. */
  id: Schema.Number,
  regionId: Schema.String,
  itemId: Schema.String,
  /** The item whose content holds this item's region; `null` for the shell's outermost regions. */
  parent: Schema.NullOr(Schema.Number),
})
export type SlotNode = typeof SlotNode.Type
export type SlotTree = ReadonlyArray<SlotNode>

/** The pinned item and the items it sits in, outermost first: the panel's breadcrumbs. */
const ancestry = (input: { readonly tree: SlotTree; readonly id: number }): ReadonlyArray<SlotNode> => {
  const byId = new Map(input.tree.map(node => [node.id, node]))
  const chain: Array<SlotNode> = []
  for (let node = byId.get(input.id); node !== undefined; node = node.parent === null ? undefined : byId.get(node.parent)) chain.unshift(node)
  return chain
}

type TreeRow =
  | { readonly _tag: 'Region'; readonly regionId: string; readonly depth: number }
  | { readonly _tag: 'Item'; readonly node: SlotNode; readonly depth: number; readonly expanded: boolean }

/** The rows drawn: each region a header over its items, and only the selected item and its ancestors expanded. */
const treeRows = (input: { readonly tree: SlotTree; readonly selected: number }): ReadonlyArray<TreeRow> => {
  const open = new Set(ancestry({ tree: input.tree, id: input.selected }).map(node => node.id))
  const level = (parent: number | null, depth: number): ReadonlyArray<TreeRow> => {
    const children = input.tree.filter(node => node.parent === parent)
    const regions = [...new Set(children.map(node => node.regionId))]
    return regions.flatMap(regionId => [
      { _tag: 'Region' as const, regionId, depth },
      ...children
        .filter(node => node.regionId === regionId)
        .flatMap(node => [{ _tag: 'Item' as const, node, depth, expanded: open.has(node.id) }, ...(open.has(node.id) ? level(node.id, depth + 1) : [])]),
    ])
  }
  return level(null, 0)
}

/** The selection after a key; any other key keeps it. */
const moveSelection = (input: { readonly tree: SlotTree; readonly selected: number; readonly key: string }): number => {
  const items = treeRows(input).flatMap(row => (row._tag === 'Item' ? [row.node.id] : []))
  const at = items.indexOf(input.selected)
  const current = input.tree.find(node => node.id === input.selected)
  if (at === -1 || current === undefined) return input.selected
  switch (input.key) {
    case 'ArrowDown':
      return items[at + 1] ?? input.selected
    case 'ArrowUp':
      return items[at - 1] ?? input.selected
    case 'ArrowLeft':
      return current.parent ?? input.selected
    case 'ArrowRight':
      return input.tree.find(node => node.parent === input.selected)?.id ?? input.selected
    case 'Home':
      return items[0] ?? input.selected
    case 'End':
      return items.at(-1) ?? input.selected
    default:
      return input.selected
  }
}

/** The shell's own items (`core:*`) are no plugin's: no contribution to explain. */
const isShell = (node: SlotNode) => node.itemId.startsWith('core:')

/**
 * The tree without the regions only the shell fills (its drawer, scrim and notices): a shell item stays when it holds a
 * plugin's item somewhere below it, or is on the selected path, so the picked item and its breadcrumbs always show.
 */
const withoutShell = (input: { readonly tree: SlotTree; readonly selected: number }): SlotTree => {
  const kept = new Set(ancestry({ tree: input.tree, id: input.selected }).map(node => node.id))
  for (const node of input.tree) if (!isShell(node)) for (const above of ancestry({ tree: input.tree, id: node.id })) kept.add(above.id)
  return input.tree.filter(node => kept.has(node.id))
}

/** The slot tree's reads, as the Inspect panel uses them. */
export class SlotTrees {
  static readonly withoutShell = withoutShell
  static readonly ancestry = ancestry
  static readonly rows = treeRows
  static readonly move = moveSelection
}
