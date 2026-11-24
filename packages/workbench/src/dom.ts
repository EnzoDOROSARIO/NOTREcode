import type { DropTarget, Edge } from './layout/schema.ts'

/**
 * Reading the drawn workbench: which drop target is under the pointer and how large a branch is. These run only in
 * the gesture subscription, so the layout operations stay pure and the view stays a function of the Model.
 */

/** A group's edge band where a drop splits instead of merging, as a share of its size. */
const edgeZone = 0.25
/** Pixels from the workbench border where a drop docks at the workbench edge. */
const rootZone = 24

const nearestEdge = (fx: number, fy: number): { readonly edge: Edge; readonly distance: number } => {
  const candidates: ReadonlyArray<{ readonly edge: Edge; readonly distance: number }> = [
    { edge: 'left', distance: fx },
    { edge: 'right', distance: 1 - fx },
    { edge: 'top', distance: fy },
    { edge: 'bottom', distance: 1 - fy },
  ]
  return candidates.reduce((best, next) => (next.distance < best.distance ? next : best))
}

/**
 * Where a tab dragged to (`x`, `y`) would land; `null` outside every target. A tab strip wins over the workbench edge
 * band (strips run along the top edge), the band wins over a group's own edges.
 */
const dropTargetAt = (x: number, y: number): DropTarget | null => {
  const root = document.querySelector('[data-wb-root]')
  const hit = document.elementFromPoint(x, y)
  if (root === null || hit === null || !root.contains(hit)) return null
  const strip = hit.closest('[data-wb-tabs]')
  const stripGroup = strip?.getAttribute('data-wb-tabs')
  if (strip !== null && stripGroup !== null && stripGroup !== undefined) {
    const tabs = [...strip.querySelectorAll('[data-wb-tab]')]
    const index = tabs.filter(tab => {
      const rect = tab.getBoundingClientRect()
      return rect.left + rect.width / 2 < x
    }).length
    return { _tag: 'Tab', group: stripGroup, index }
  }
  const bounds = root.getBoundingClientRect()
  const band = nearestEdge((x - bounds.left) / bounds.width, (y - bounds.top) / bounds.height)
  const bandPixels = band.edge === 'left' || band.edge === 'right' ? band.distance * bounds.width : band.distance * bounds.height
  if (bandPixels < rootZone) return { _tag: 'Root', edge: band.edge }
  const group = hit.closest('[data-wb-group]')
  const groupId = group?.getAttribute('data-wb-group')
  if (group === null || groupId === null || groupId === undefined) return null
  if (group.hasAttribute('data-wb-floating')) return { _tag: 'Center', group: groupId }
  const rect = group.getBoundingClientRect()
  const zone = nearestEdge((x - rect.left) / rect.width, (y - rect.top) / rect.height)
  return zone.distance < edgeZone ? { _tag: 'Edge', group: groupId, edge: zone.edge } : { _tag: 'Center', group: groupId }
}

/** The drawn size of the branch at `path` along its orientation (0 when it is not drawn). */
const branchExtent = (path: ReadonlyArray<number>): number => {
  const branch = document.querySelector(`[data-wb-branch="${path.join('.')}"]`)
  if (branch === null) return 0
  const rect = branch.getBoundingClientRect()
  return branch.getAttribute('data-orientation') === 'column' ? rect.height : rect.width
}

const rootSize = (): { readonly width: number; readonly height: number } => {
  const rect = document.querySelector('[data-wb-root]')?.getBoundingClientRect()
  return { width: rect?.width ?? 0, height: rect?.height ?? 0 }
}

/** Reading the drawn workbench during a gesture. */
export const WorkbenchDom = { dropTargetAt, branchExtent, rootSize }
