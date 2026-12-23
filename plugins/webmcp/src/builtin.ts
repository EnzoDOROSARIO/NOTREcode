import { WebMcpOptions } from './contracts.ts'

/**
 * WebMCP (`webmcp.page`, `page.tools`, `page.call`): the web UI registers the exposed operations and its page actions as
 * tools on `document.modelContext`, so an agent in the browser drives the real app; `page.tools`/`page.call` let the CLI
 * and an agent outside the browser drive an open page over the Chrome DevTools protocol. Off on a fresh installation
 *: an agent drives a person's page only once they turned that on. On, the server half is two
 * declarations and the page half a lazy chunk a browser without WebMCP never loads.
 * `plugins.builtin.webmcp.config.origins` lists the origins allowed to register tools (loopback and this installation's
 * own served origins by default); `plugins disable webmcp` removes even the page's feature check.
 *
 * The entry lives in the package it loads rather than in the runtime's list: the runtime imports the `./builtin`
 * module of every package the distribution ships (`distribution-entries.ts`), so a build without `@notrecode/webmcp` starts without it.
 * It is a declaration, not a `BuiltinPlugin`: the runtime builds the registry entry from it with its own `builtin()`
 * helper, which is what keeps this module free of a runtime import — the runtime imports it.
 */
export const webmcpBuiltin = {
  id: 'webmcp',
  description:
    'WebMCP: agents in the browser call the exposed operations and the page actions (panels, threads, settings, palette) as tools of the web UI; `notre page tools` drives an open page from outside the browser.',
  enabledByDefault: false,
  config: WebMcpOptions,
  manifest: { tags: ['ui', 'agents'] as const, area: 'general' as const, name: 'WebMCP', capabilities: { operations: ['webmcp.*', 'page.*'] } },
  // The plugin is imported only when the entry is enabled: a deployment that turns WebMCP off never evaluates it.
  load: async (config: typeof WebMcpOptions.Type) => [(await import('./index.ts')).makeWebMcpPlugin(config)],
}
