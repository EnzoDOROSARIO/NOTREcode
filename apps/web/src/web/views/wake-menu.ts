import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { css } from '../design/css.ts'
import { icon } from '../icons.ts'
import { ButtonStyles } from '../ui/button.ts'
import { scopedId } from '../id-scope.ts'
import { placeable } from './lazy-bundle.ts'

const Wake = Schema.Struct({ id: Schema.String, summary: Schema.String })

export const Model = Schema.Struct({
  open: Schema.Boolean,
  /** The thread the menu was opened for; its wakes are what the list shows. */
  threadId: Schema.String,
  wakes: Schema.Array(Wake),
  pr: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

/** The three sources this menu offers; the contract's wider `WakeSource` accepts them. */
const WakeOn = Schema.Literals(['timer', 'run', 'pr'])
export const Choice = Schema.Struct({ on: WakeOn, target: Schema.String, event: Schema.optionalKey(Schema.String) })
export type Choice = typeof Choice.Type

export const Message = defineMessageUnion({
  Toggled: { threadId: Schema.String },
  /** The palette's "Wake me when…": opens the menu, never closes it. */
  Opened: { threadId: Schema.String },
  Closed: {},
  Listed: { wakes: Schema.Array(Wake) },
  Chose: { choice: Choice },
  TypedPr: { value: Schema.String },
  Cancelled: { id: Schema.String },
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

/**
 * The header button's own classes: the button draws at boot (`while` below), the menu's panel and its call styles load
 * with `wake-menu-body.ts` on the first open.
 */
export const wakeButtonStyles = {
  anchor: css.class({ position: 'relative', display: 'inline-flex', flex: 'none' }),
  button: css.class({ width: '30px', minWidth: '30px', height: '30px', minHeight: '30px', padding: 0 }),
}

export interface Inputs {
  /** The open thread; the menu only shows once a thread exists. */
  readonly threadId: string
  /** The run the header shows, so "when this run finishes" can name it. */
  readonly runId: string
  readonly runActive: boolean
}

/**
 * "Wake me when…" on the thread header: schedule (`wake.me`), list and cancel the thread's wake-ups. The button draws
 * with the header; the menu's update, its commands and the contract load with `wake-menu-body.ts` on the first open, so
 * a page that never schedules a wake never pays for them (plans/17 WB7).
 */
export const WakeMenu = placeable(
  Bundle.lazy(
    {
      name: 'WakeMenu',
      Model,
      Message,
      init: () => ({ model: wakeMenuInitial }),
      // Before the first open the menu is closed, so the header only needs its button: the same markup the body draws.
      while: defineView<Model, Message, Inputs>((model, inputs, h) => {
        if (inputs.threadId === '') return h.span([], [])
        return h.div(
          [h.Class(wakeButtonStyles.anchor)],
          [
            Button.view(
              {
                label: 'Wake me when…',
                icon: icon('clock', h),
                style: ButtonStyles.icon,
                onClick: Message.Toggled({ threadId: inputs.threadId }),
                attributes: {
                  button: [
                    h.Id(scopedId('wake-button')),
                    h.Class(wakeButtonStyles.button),
                    h.AriaExpanded(model.open),
                    h.AriaHasPopup('menu'),
                    h.AriaControls(scopedId('wake-menu')),
                    h.DataAttribute('count', String(model.wakes.length)),
                  ],
                },
              },
              h,
            ),
          ],
        )
      }),
    },
    () => import('./wake-menu-body.ts').then(chunk => chunk.body),
  ),
)

export const wakeMenuInitial: Model = { open: false, threadId: '', wakes: [], pr: '', busy: false, error: '' }

/** The message that opens the menu for a thread, for the shell's command palette. */
export const openWakeMenu = (threadId: string) => Message.Opened({ threadId })
