import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry } from '@notrecode/docklayout/ui/body'
import { Effect } from 'effect'
import { type ShellBodyRequirements, ShellLayout } from '../src/web/shell/shell-layout.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'
import { pageActions } from '../src/web/shell-actions.ts'
// @vitest-environment happy-dom

/**
 * Owner 2026-12-11: the connection bar pushed the whole page down and back up, twice for a two-second blip. A drop now
 * shows only once it outlasted its grace (`OfflineLasted`), "Back online" follows only a drop the page showed, and the
 * update card's Later puts the reload off.
 */

const registry = createRegistry<ShellBodyRequirements>()
ShellLayout.registerKinds(registry)
const shell = makeShellUpdate({ registry, shellActions: makeShellActions(Effect.succeed(pageActions)), dialogs: makeDialogHost() })

const through = (model: ShellModel, ...messages: ReadonlyArray<ShellMessage>) =>
  messages.reduce((current, message) => shell.update(current, message).model, model)

const connected = through(shell.init('').model, ShellMessage.ReceivedStatus({ status: 'connected' }))

describe('the connection card', () => {
  it('a blip shorter than the grace draws nothing, going or coming back', () => {
    const dropped = through(connected, ShellMessage.ReceivedStatus({ status: 'reconnecting' }))
    assert.isFalse(dropped.offlineShown)
    const back = through(dropped, ShellMessage.ReceivedStatus({ status: 'connected' }))
    assert.isFalse(back.reconnected)
  })

  it('a drop that outlasted the grace shows, and its return says Back online', () => {
    const shown = through(connected, ShellMessage.ReceivedStatus({ status: 'reconnecting' }), ShellMessage.OfflineLasted())
    assert.isTrue(shown.offlineShown)
    const back = through(shown, ShellMessage.ReceivedStatus({ status: 'connected' }))
    assert.isTrue(back.reconnected)
    assert.isFalse(back.offlineShown)
  })

  it('a grace that ends after the connection came back shows nothing', () => {
    const back = through(connected, ShellMessage.ReceivedStatus({ status: 'reconnecting' }), ShellMessage.ReceivedStatus({ status: 'connected' }))
    assert.isFalse(through(back, ShellMessage.OfflineLasted()).offlineShown)
  })

  it('Later puts the reload off', () => {
    const ready = through(connected, ShellMessage.ReceivedUpdate())
    assert.isTrue(ready.updateReady)
    assert.isFalse(through(ready, ShellMessage.DismissedUpdate()).updateReady)
  })
})
