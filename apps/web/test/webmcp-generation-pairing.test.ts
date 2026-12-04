// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import { makeDialogHost } from '@maocode/ui-control/dialog'
import { createRegistry } from '@maocode/docklayout/ui/body'
import { Effect } from 'effect'
import { type ShellBodyRequirements, ShellLayout } from '../src/web/shell/shell-layout.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'

/**
 * A WebMCP pairing belongs to one kernel generation (`plugins/webmcp/src/pages.ts`). Since the rail foot's Pair WebMCP
 * became a command item that always shows (a9d546fb5), its press only re-pairs once the strip has let the withdrawn
 * pairing go: the plugins' load that follows a generation swap ends it, and says so.
 */
const shell = () => {
  const registry = createRegistry<ShellBodyRequirements>()
  ShellLayout.registerKinds(registry)
  return makeShellUpdate({ registry, shellActions: makeShellActions(Effect.succeed(() => [])), dialogs: makeDialogHost() })
}

describe('a WebMCP pairing across a plugin generation', () => {
  const pairing = { id: 'first', origin: 'http://localhost', participant: 'person' }

  it('ends when the plugins load again, so the next press pairs anew', () => {
    const update = shell()
    const loaded = update.update(update.init('').model, ShellMessage.LoadedPluginUi({ entries: 0, enabled: ['webmcp'] })).model
    const requested = update.update(loaded, ShellMessage.WebMcpPairRequested()).model
    const paired = update.update(requested, ShellMessage.WebMcpPaired(pairing)).model
    expect(paired.webmcpPairing?.id).toBe('first')

    const swapped = update.update(paired, ShellMessage.LoadedPluginUi({ entries: 0, enabled: ['webmcp', 'discovery'] })).model
    expect(swapped.webmcpPairing).toBeNull()
    expect(swapped.webmcpRequested).toBe(false)
    expect(swapped.webmcpError).toContain('Pair again')
    expect(swapped.enabledPlugins).toEqual(['webmcp', 'discovery'])

    const again = update.update(swapped, ShellMessage.WebMcpPairRequested()).model
    expect(again.webmcpRequested).toBe(true)
    expect(again.webmcpError).toBe('')
  })

  it('keeps a request that has not paired yet', () => {
    const update = shell()
    const loaded = update.update(update.init('').model, ShellMessage.LoadedPluginUi({ entries: 0, enabled: ['webmcp'] })).model
    const requested = update.update(loaded, ShellMessage.WebMcpPairRequested()).model
    const reloaded = update.update(requested, ShellMessage.LoadedPluginUi({ entries: 0, enabled: ['webmcp'] })).model
    expect(reloaded.webmcpRequested).toBe(true)
    expect(reloaded.webmcpError).toBe('')
  })
})

/** `webmcp.autoPair`: the owner's loopback tab pairs itself once per page load, and a revoke is final until a reload. */
describe('a WebMCP pairing on load', () => {
  const pairing = { id: 'auto', origin: 'http://127.0.0.1', participant: 'owner' }
  const loaded = (update: ReturnType<typeof shell>) =>
    update.update(update.init('').model, ShellMessage.LoadedPluginUi({ entries: 0, enabled: ['webmcp'] })).model

  it('pairs folded when the page allows it, and a revoke does not pair again', () => {
    const update = shell()
    const paired = update.update(
      update.update(loaded(update), ShellMessage.WebMcpAutoChecked({ pair: true, folded: true })).model,
      ShellMessage.WebMcpPaired(pairing),
    ).model
    expect(paired.webmcpRequested).toBe(true)
    expect(paired.webmcpAuto).toBe('pairing')
    expect(paired.webmcpHidden).toBe(true)
    const revoked = update.update(paired, ShellMessage.WebMcpPairEnded({ error: '' })).model
    expect(revoked.webmcpAuto).toBe('checked')
    expect(update.update(revoked, ShellMessage.WebMcpAutoChecked({ pair: true, folded: true })).model.webmcpRequested).toBe(false)
  })

  it('leaves the tab unpaired when the page declines, and a click before the answer stays a click', () => {
    const update = shell()
    const declined = update.update(loaded(update), ShellMessage.WebMcpAutoChecked({ pair: false, folded: false })).model
    expect(declined.webmcpRequested).toBe(false)
    expect(declined.webmcpAuto).toBe('checked')
    const clicked = update.update(loaded(update), ShellMessage.WebMcpPairRequested()).model
    const answered = update.update(clicked, ShellMessage.WebMcpAutoChecked({ pair: true, folded: true })).model
    expect(answered.webmcpHidden).toBe(false)
    expect(answered.webmcpAuto).toBe('checked')
  })

  it('pairs again after a plugin reload or a dropped connection, without an error', () => {
    const update = shell()
    const paired = update.update(
      update.update(loaded(update), ShellMessage.WebMcpAutoChecked({ pair: true, folded: false })).model,
      ShellMessage.WebMcpPaired(pairing),
    ).model
    const swapped = update.update(paired, ShellMessage.LoadedPluginUi({ entries: 0, enabled: ['webmcp'] })).model
    expect(swapped.webmcpAuto).toBe('unchecked')
    expect(swapped.webmcpError).toBe('')
    const dropped = update.update(paired, ShellMessage.ReceivedStatus({ status: 'closed' })).model
    expect(dropped.webmcpAuto).toBe('unchecked')
    expect(dropped.webmcpRequested).toBe(false)
  })
})
