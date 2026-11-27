import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of Settings › General: an empty Model and one message, because the view is an Effect UI island that
 * reads its own data (`config-component.ts`). Its update and view still load with the settings chunk (`config-body.ts`).
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({ Load: {} })
export type Message = typeof Message.Type

/**
 * Settings › General: every plugin's settings as forms from their Schemas, what differs from the defaults, export and
 * import, all inside an Effect UI island (`config-component.ts`); the shell keeps no part of it.
 */
export const ConfigView = placeable(
  Bundle.lazy(
    {
      name: 'Config',
      Model,
      Message,
      init: () => ({ model: {}, commands: [] }),
    },
    () => import('./config-body.ts').then(chunk => chunk.body),
  ),
)

export type ConfigModel = Model
