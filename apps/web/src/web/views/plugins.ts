import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of Settings › Plugins' "Plugin file versions": an empty Model and one message, because the view is
 * an Effect UI island that reads its own data (`plugins-component.ts`). Its update and view still load with the settings
 * chunk (`plugins-body.ts`).
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({ Install: {} })
export type Message = typeof Message.Type

/** What Settings › Plugins tells the shell: its empty list's "Install a plugin" opens the manager's install form. */
export const OpenedInstall = Schema.TaggedStruct('OpenedInstall', {})
export type PluginsOut = typeof OpenedInstall.Type

/**
 * The island's chunk loads the first time the shell draws this view (the Settings tab), never at boot: `Bundle.lazy`
 * otherwise waits for a Message inside the bundle, and this bundle sends none before its island exists.
 */
let loadPlugins: () => void = () => {}

const plugins = Bundle.lazy(
  {
    name: 'Plugins',
    Model,
    Message,
    init: () => ({ model: {}, commands: [] }),
    while: defineView<Model, Message>((_model, h) => {
      loadPlugins()
      return h.div([], [])
    }),
  },
  () => import('./plugins-body.ts').then(chunk => chunk.body),
)

export const Plugins = placeable(plugins)

loadPlugins = plugins.load
