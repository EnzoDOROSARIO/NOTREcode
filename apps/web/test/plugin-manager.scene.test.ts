import { assert, describe, it } from '@effect/vitest'
import { Schema, Stream } from 'effect'
import { Mount } from 'foldkit'
import { Scene, Story } from 'foldkit/test'
import { body as pluginManagerBody } from '../src/web/views/plugin-manager-body.ts'
import { Message as PluginManagerMessage } from '../src/web/views/plugin-manager.ts'

/**
 * The shell's half of Settings › Plugins (`views/plugin-manager-body.ts`): the Plugins panel's empty list asks the
 * manager's install form to open, and the island's `InstallClosed` event takes that request back so a later mount does
 * not open the form again. The island's own half is `plugin-manager.effect.test.ts`.
 */

/** The plugin-manager island's Mount, by name: its own definition lives in the module the island loads lazily. */
const pluginManagerIsland = Mount.defineStream('PluginManagerIsland', {
  args: { openInstall: Schema.optionalKey(Schema.Boolean) },
  messages: [PluginManagerMessage.Load, PluginManagerMessage.InstallClosed],
  execute: () => Stream.never,
})

const view = pluginManagerBody.view
if (view === undefined) throw new Error('the plugin-manager body has no view')

describe('Settings › Plugins in the shell', () => {
  it('the island reports the install form closed: the shell drops the request the Plugins panel made', () => {
    Story.story(
      pluginManagerBody.update,
      Story.given({ installOpen: true }),
      Story.message(PluginManagerMessage.InstallClosed()),
      Story.model(model => assert.isFalse(model.installOpen, 'a revisit must not reopen the install form')),
    )
  })

  it('a request mounts the install form open, and a revisit after it closed mounts the form closed', () => {
    Scene.scene(
      { update: pluginManagerBody.update, view },
      Scene.given({ installOpen: true }),
      Scene.Mount.expectHas(pluginManagerIsland({ openInstall: true })),
      Scene.Mount.resolve(pluginManagerIsland, PluginManagerMessage.InstallClosed()),
    )
    Scene.scene(
      { update: pluginManagerBody.update, view },
      Scene.given({ installOpen: false }),
      Scene.Mount.expectHas(pluginManagerIsland({ openInstall: false })),
      Scene.Mount.resolve(pluginManagerIsland, PluginManagerMessage.InstallClosed()),
    )
  })
})
