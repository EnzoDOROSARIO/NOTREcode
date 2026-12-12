/**
 * Which plugin API modules this process hands a plugin file, registered by the host entry (`apps/cli/src/start.ts`,
 * `packages/sdk/src/local.ts`) before anything boots. Import-free on purpose: every `notre` invocation registers here, and
 * reaching `plugin-api.ts` for it loaded the plugin host in front of every command's dispatch.
 */
export type PluginApiModules = () => Promise<ReadonlyArray<import('@notrecode/plugin-host').PluginApiModule>>

let registered: PluginApiModules | undefined

/** Called on first use, so a boot with no plugin files imports no module. */
export const registerPluginApiModules = (modules: PluginApiModules): void => {
  registered = modules
}

export const registeredPluginApiModules = (): PluginApiModules | undefined => registered
