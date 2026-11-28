import { WebMcpOptions } from '@maocode/webmcp/contracts'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * WebMCP (`webmcp.page`, `page.tools`, `page.call`): the web UI registers the exposed operations and its page actions as
 * tools on `document.modelContext`, so an agent in the browser drives the real app; `page.tools`/`page.call` let the CLI
 * and an agent outside the browser drive an open page over the Chrome DevTools protocol. On by default: the server half is
 * two declarations, and the page half is a lazy chunk a browser without WebMCP never loads.
 * `plugins.builtin.webmcp.config.origins` lists the origins allowed to register tools (loopback and this installation's
 * own served origins by default); `plugins disable webmcp` removes even the page's feature check.
 */
export const webmcpBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'webmcp',
    description:
      'WebMCP: agents in the browser call the exposed operations and the page actions (panels, threads, settings, palette) as tools of the web UI; `mao page tools` drives an open page from outside the browser.',
    enabledByDefault: true,
    config: WebMcpOptions,
    manifest: {
      name: 'WebMCP',
      capabilities: { operations: ['webmcp.*', 'page.*'] },
    },
    load: async config => [(await loadPlugin('@maocode/webmcp')).makeWebMcpPlugin(config)],
  })
