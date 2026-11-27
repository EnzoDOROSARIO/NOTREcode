import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of Settings › Plugins: one flag, because the view is an Effect UI island that reads its own data
 * (`plugin-manager-component.ts`). The flag is the request the Plugins panel's empty list makes — "open the install
 * form" — which only the shell can carry across two panels; the island reads it at mount and says when the form closed
 * (`InstallClosed`), so a later mount does not open it again. Its update and view still load with the settings chunk
 * (`plugin-manager-body.ts`).
 */
export const Model = Schema.Struct({
  /** The Plugins panel's empty list asked for the install form: the island opens it when it mounts with this set. */
  installOpen: Schema.Boolean,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({ Load: {}, InstallClosed: {} })
export type Message = typeof Message.Type

/**
 * Settings › Plugins: every plugin with its switch, a search, an info sheet with the config form its Schema generates,
 * install from a directory, git URL or npm package, and packs, all inside an Effect UI island
 * (`plugin-manager-component.ts`); the shell keeps no part of it.
 */
export const PluginManager = placeable(
  Bundle.lazy(
    {
      name: 'PluginManager',
      Model,
      Message,
      init: () => ({ model: { installOpen: false }, commands: [] }),
    },
    () => import('./plugin-manager-body.ts').then(chunk => chunk.body),
  ),
)

export type PluginManagerModel = Model
