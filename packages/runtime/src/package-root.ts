import { FileUrls } from '@notrecode/host/file-url'

/**
 * A plugin package's directory, or `undefined` when this build cannot name one: a compiled `notre` embeds its modules in
 * `$bunfs` and has no `node_modules` beside it, so `import.meta.resolve` answers a `ResolveMessage` there. A plugin whose
 * setup serves its own `ui/` folder asks for the folder and skips that contribution when there is none, so a bundled
 * build loads the plugin instead of excluding it (leftovers died on the unguarded resolution: every live config edit then
 * failed with "the new plugin set was not loaded").
 */
export const pluginPackageRoot = (specifier: string): string | undefined => {
  try {
    return FileUrls.toPath(new URL('..', import.meta.resolve(specifier))).replace(/\/$/u, '')
  } catch {
    return undefined
  }
}
