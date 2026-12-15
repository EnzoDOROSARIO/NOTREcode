import type { PluginModules, PluginPackageName } from './plugin-loaders.gen.ts'

/**
 * The generated loader table, imported on first use: importing it statically put all seventy plugin packages in the import
 * graph of every module that reads the builtins, so every unit test holding the distribution fixture loaded
 * `plugins/threads/src/facts-contracts.ts` and that module became a G15 hub. The table still resolves each plugin with its
 * own `import()`; nothing about when a plugin loads changed.
 */
export const loadPlugin = async <Name extends PluginPackageName>(name: Name): Promise<PluginModules[Name]> =>
  (await import('./plugin-loaders.gen.ts')).loadPlugin(name)
