import type { Rect } from '../render/screen.ts'
import type { Model, StarterTask } from './model.ts'
import { Pastes } from './pastes.ts'

interface Regions {
  readonly tooSmall: boolean
  readonly sidebar: Rect | null
  readonly starters: Rect | null
  readonly timeline: Rect
  readonly composer: Rect
  readonly status: Rect
}

const minimumSize = { width: 40, height: 10 } as const

const zero: Rect = { x: 0, y: 0, width: 0, height: 0 }

/** Whether the sidebar shows: the user's toggle, else on from 80 columns. */
const sidebarShown = (model: Model) => model.showSidebar ?? model.width >= 80

/**
 * The draft's suggestions (`starters.list`): they belong to an empty new thread and to nothing else, so an open thread
 * keeps its timeline and a draft that already sent something shows no rows.
 */
const starterTasks = (model: Model): ReadonlyArray<StarterTask> => (model.selected === null && model.messages.length === 0 ? model.starters : [])

/** The rows a starter block draws: a title border, one line per task (capped at three) and the bottom border. */
const starterHeight = (tasks: ReadonlyArray<StarterTask>) => (tasks.length === 0 ? 0 : Math.min(tasks.length, 3) + 2)

/**
 * Where each region goes at the model's size. Shared by the view (drawing) and the update (mouse hits), so a click lands
 * on what is drawn. The sidebar is 24 columns at 80, 32 from 120; the composer grows with its text up to 8 rows; the
 * starter block sits above the composer and only takes rows the timeline can spare.
 */
const layoutOf = (model: Model): Regions => {
  const width = model.width
  const height = model.height
  if (width < minimumSize.width || height < minimumSize.height)
    return {
      tooSmall: true,
      sidebar: null,
      starters: null,
      timeline: zero,
      composer: zero,
      status: { x: 0, y: Math.max(0, height - 1), width, height: Math.min(1, height) },
    }
  const status: Rect = { x: 0, y: height - 1, width, height: 1 }
  const sidebarWidth = sidebarShown(model) ? (width >= 120 ? 32 : width >= 80 ? 24 : Math.min(28, width - 20)) : 0
  const sidebar: Rect | null = sidebarWidth > 0 ? { x: 0, y: 0, width: sidebarWidth, height: height - 1 } : null
  const mainWidth = width - sidebarWidth
  const composerRows = Pastes.view(model.composer, model.pastes, Math.max(1, mainWidth - 4)).rows.length
  const composerHeight = Math.min(8, Math.max(3, composerRows + 2), Math.max(3, Math.floor((height - 1) / 2)))
  const composer: Rect = { x: sidebarWidth, y: height - 1 - composerHeight, width: mainWidth, height: composerHeight }
  // A whole block or none: half a suggestion list reads worse than none, and the prompt box never loses a row to it.
  const wanted = starterHeight(starterTasks(model))
  const spare = Math.max(0, composer.y - 1)
  const starters: Rect | null = wanted > 0 && wanted <= spare ? { x: sidebarWidth, y: composer.y - wanted, width: mainWidth, height: wanted } : null
  const timeline: Rect = { x: sidebarWidth, y: 0, width: mainWidth, height: starters?.y ?? composer.y }
  return { tooSmall: false, sidebar, starters, timeline, composer, status }
}

/** Whether a cell is inside a rectangle. */
const contains = (rect: Rect | null, x: number, y: number) => rect !== null && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height

/** Where the regions go at a size; shared by the view and by mouse hit-testing. */
export class Layout {
  static readonly of = layoutOf
  static readonly sidebarShown = sidebarShown
  static readonly starterTasks = starterTasks
  static readonly contains = contains
  static readonly minimum = minimumSize
}
