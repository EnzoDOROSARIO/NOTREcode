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
describe('a WebMCP pairing across a plugin generation', () => {
  const shell = () => {
    const registry = createRegistry<ShellBodyRequirements>()
    ShellLayout.registerKinds(registry)
    return makeShellUpdate({ registry, shellActions: makeShellActions(Effect.succeed(() => [])), dialogs: makeDialogHost() })
  }
  const pairing = { id: 'first', origin: 'http://localhost', participant: 'person', expiresAt: 1 }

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
