import { Effect } from 'effect'
import { iconByName } from './icons.ts'
import { KernelClient } from './kernel-client.ts'
import { registry } from './layout.ts'

let unregister: () => void = () => undefined

/**
 * Registers the panel kinds and slot items plugins declare (`ui.contributions`) on the shell's registry, replacing
 * what an earlier connection registered (a plugin may have been disabled meanwhile). A frame may call the operations
 * its plugin exposes (`plugins.list` → `exposes`); the kernel still checks every call as for any client. The contract
 * modules load here, after the first paint, not with the page.
 */
export const loadPluginUi = Effect.gen(function* () {
  const client = yield* KernelClient
  const [{ uiContributions }, { pluginsList }, { PluginUi }] = yield* Effect.promise(() =>
    Promise.all([import('@maocode/docklayout/contracts'), import('@maocode/plugin-manager/contracts'), import('@maocode/docklayout/sources')]),
  )
  const [entries, plugins] = yield* Effect.all([client.invoke(uiContributions, {}), client.invoke(pluginsList, {}).pipe(Effect.orElseSucceed(() => []))], {
    concurrency: 'unbounded',
  })
  unregister()
  unregister = PluginUi.registerContributions({
    registry,
    entries,
    builtins: {},
    invoke: client.invoke,
    invokeById: client.invokeById,
    icons: iconByName,
    grants: Object.fromEntries(plugins.map(plugin => [plugin.id, plugin.exposes])),
  })
  return entries.length
})
