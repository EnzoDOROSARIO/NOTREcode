import type { Rect } from '../render/screen.ts'
import type { Model } from './model.ts'
import { Pastes } from './pastes.ts'

interface Regions {
  readonly tooSmall: boolean
  readonly sidebar: Rect | null
  readonly timeline: Rect
  readonly composer: Rect
  readonly status: Rect
}

const minimumSize = { width: 40, height: 10 } as const

const zero: Rect = { x: 0, y: 0, width: 0, height: 0 }

/** Whether the sidebar shows: the user's toggle, else on from 80 columns. */
const sidebarShown = (model: Model) => model.showSidebar ?? model.width >= 80

/**
 * Where each region goes at the model's size. Shared by the view (drawing) and the update (mouse hits), so a click lands
 * on what is drawn. The sidebar is 24 columns at 80, 32 from 120; the composer grows with its text up to 8 rows.
 */
const layoutOf = (model: Model): Regions => {
  const width = model.width
  const height = model.height
  if (width < minimumSize.width || height < minimumSize.height)
    return { tooSmall: true, sidebar: null, timeline: zero, composer: zero, status: { x: 0, y: Math.max(0, height - 1), width, height: Math.min(1, height) } }
  const status: Rect = { x: 0, y: height - 1, width, height: 1 }
  const sidebarWidth = sidebarShown(model) ? (width >= 120 ? 32 : width >= 80 ? 24 : Math.min(28, width - 20)) : 0
  const sidebar: Rect | null = sidebarWidth > 0 ? { x: 0, y: 0, width: sidebarWidth, height: height - 1 } : null
  const mainWidth = width - sidebarWidth
  const composerRows = Pastes.view(model.composer, model.pastes, Math.max(1, mainWidth - 4)).rows.length
  const composerHeight = Math.min(8, Math.max(3, composerRows + 2), Math.max(3, Math.floor((height - 1) / 2)))
  const composer: Rect = { x: sidebarWidth, y: height - 1 - composerHeight, width: mainWidth, height: composerHeight }
  const timeline: Rect = { x: sidebarWidth, y: 0, width: mainWidth, height: height - 1 - composerHeight }
  return { tooSmall: false, sidebar, timeline, composer, status }
}

/** Whether a cell is inside a rectangle. */
const contains = (rect: Rect | null, x: number, y: number) => rect !== null && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height

/** Where the regions go at a size; shared by the view and by mouse hit-testing. */
export class Layout {
  static readonly of = layoutOf
  static readonly sidebarShown = sidebarShown
  static readonly contains = contains
  static readonly minimum = minimumSize
}
