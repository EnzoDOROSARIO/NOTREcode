import type { Rect } from '../render/screen.ts'
import type { Model, StarterTask } from './model.ts'
import { PanePolicy } from './pane-policy.ts'
import { Pastes } from './pastes.ts'

const starterTasks = (model: Model): ReadonlyArray<StarterTask> => (model.selected === null && model.messages.length === 0 ? model.starters : [])
const starterHeight = (tasks: ReadonlyArray<StarterTask>) => (tasks.length === 0 ? 0 : Math.min(tasks.length, 3) + 2)

const layoutOf = (model: Model) => {
  const size = { width: model.width, height: model.height }
  const intent = model.panes.intent
  const provisional = PanePolicy.resolve({ size, intent, focus: model.focus, composerHeight: 3 })
  const rows = Pastes.view(model.composer, model.pastes, Math.max(1, provisional.composer.width - 4)).rows.length
  const frame = PanePolicy.resolve({ size, intent, focus: model.focus, composerHeight: rows + 2 })
  const wanted = starterHeight(starterTasks(model))
  const spare = Math.max(0, frame.composer.y - 1)
  const starters: Rect | null =
    frame.composer.height > 0 && wanted > 0 && wanted <= spare
      ? { x: frame.composer.x, y: frame.composer.y - wanted, width: frame.composer.width, height: wanted }
      : null
  return { ...frame, starters, timeline: starters === null ? frame.timeline : { ...frame.timeline, height: starters.y } }
}

export class Layout {
  static readonly of = layoutOf
  static readonly starterTasks = starterTasks
  static readonly contains = PanePolicy.contains
  static readonly minimum = PanePolicy.minimums
}
