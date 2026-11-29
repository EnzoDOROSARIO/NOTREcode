import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { PluginManagerMessage, PluginsMessage } from '../src/web/shell/chrome-parts.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { appeared } from './fixtures/appeared.ts'
import { bootModel, bootShell, commandMessages, shellUpdate } from './fixtures/shell-root.ts'
// @vitest-environment happy-dom

/**
 * The shell's half of Settings › Plugins: the Plugins panel's empty list asks the manager's install form to open, and the
 * manager's `InstallClosed` event takes that request back so a later mount does not open the form again. The manager's
 * own half is `plugin-manager.effect.test.ts`.
 */

describe('Settings › Plugins in the shell', () => {
  it('the manager reports the install form closed: the shell drops the request the Plugins panel made', () => {
    const shell = shellUpdate()
    const asked = shell.update(bootModel(), ShellMessage.GotPluginsMessage({ message: PluginsMessage.Install() })).model
    assert.isTrue(asked.pluginManager.installOpen)
    const closed = shell.update(asked, ShellMessage.GotPluginManagerMessage({ message: PluginManagerMessage.InstallClosed() })).model
    assert.isFalse(closed.pluginManager.installOpen, 'a revisit must not reopen the install form')
  })

  it.effect('a request mounts the install form open, and a revisit after it closed mounts the form closed', () =>
    Effect.gen(function* () {
      const page = yield* bootShell()
      yield* appeared(page.element, '#thread-title')
      page.root.send(ShellMessage.GotPluginsMessage({ message: PluginsMessage.Install() }))
      for (const message of commandMessages('settings.section', page.model(), { section: 'plugins' })) page.root.send(message)
      yield* appeared(page.element, '#plugin-manager-island #plugin-install:not([hidden])')
      page.root.send(ShellMessage.GotPluginManagerMessage({ message: PluginManagerMessage.InstallClosed() }))
      yield* appeared(page.element, '#plugin-manager-island #plugin-install[hidden]')
      assert.isFalse(page.model().pluginManager.installOpen)
    }).pipe(Effect.scoped),
  )
})
