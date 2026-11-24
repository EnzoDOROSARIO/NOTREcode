import { WebMcpOptions } from '@maocode/webmcp/contracts'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * WebMCP (`webmcp.page`): the web UI registers the exposed operations and its page actions as tools on
 * `document.modelContext`, so an agent in the browser drives the real app. On by default: the server half is one
 * query, and the page half is a lazy chunk a browser without WebMCP never loads. `plugins.builtin.webmcp.config.origins`
 * lists the origins allowed to register tools (loopback by default); `plugins disable webmcp` removes even the page's
 * feature check.
 */
export const webmcpBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'webmcp',
    description: 'WebMCP: agents in the browser call the exposed operations and the page actions (panels, threads, settings, palette) as tools of the web UI.',
    enabledByDefault: true,
    config: WebMcpOptions,
    manifest: {
      name: 'WebMCP',
      capabilities: { operations: ['webmcp.*'] },
    },
    load: async config => [(await import('@maocode/webmcp')).makeWebMcpPlugin(config)],
  })
