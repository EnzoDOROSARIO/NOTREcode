import { Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { icon } from '../icons.ts'
import { placeable } from './lazy-bundle.ts'
import { ButtonStyles } from '../ui/button.ts'
import { PageUrl } from '../url-state.ts'

/**
 * The shell's side of the board: an `open` flag and the two messages that move it, because the board is an Effect UI
 * island that reads and writes its own backlog (`backlog-component.ts`). Its update and view load on first open
 * (`backlog-body.ts`).
 */
export const Model = Schema.Struct({ open: Schema.Boolean })
export type Model = typeof Model.Type

/** The board's request, sent both ways: the launcher opens it, and its island's Close event closes it. */
export const Message = defineMessageUnion({ Opened: {}, Closed: {} })
export type Message = typeof Message.Type

/** What the shell's other controls use where the Board sits: the rail's 40 px icon button, the menu's full-width row. */
export interface LauncherChrome {
  readonly style: typeof ButtonStyles.icon
  readonly width: string
}

/** The sidebar's "Board" button. It lives with the page (not the lazy body), so the first screen never waits on it. */
export const boardLauncher = <M>(h: HtmlBuilder<M>, open: M, chrome: LauncherChrome): Html =>
  Button.view(
    {
      label: 'Board',
      icon: icon('panel', h),
      style: chrome.style,
      onClick: open,
      attributes: { button: [h.Id('open-board'), h.Class(chrome.width), h.Title('Board'), h.AriaControls('backlog')] },
    },
    h,
  )

/** The island's chunk loads the first time the shell draws the open board, never before (`backlog-body.ts`, `effect-ui/island.ts`). */
let loadBoard: () => void = () => {}

const board = Bundle.lazy(
  {
    name: 'Backlog',
    Model,
    Message,
    // The URL says whether the board was open, so a reload or a shared link reopens it.
    init: () => ({ model: { open: PageUrl.read().board }, commands: [] }),
    // Closed: draw nothing and load no chunk. Open: this chunk loads, and its island mounts on the next render.
    while: defineView<Model, Message>((model, h) => {
      if (model.open) loadBoard()
      return h.div([], [])
    }),
  },
  () => import('./backlog-body.ts').then(chunk => chunk.body),
)

export const Backlog = placeable(board)

loadBoard = board.load
