import { TuiMcpOptions } from '@notrecode/tui-mcp/contracts'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * The terminal channel (`tui.pair`): a running `notre tui` pairs itself on its own authenticated connection and shows the
 * lease in its status line, so an agent can inspect and drive the terminal — the same shape WebMCP gives the browser. On
 * by default: setup does no I/O and starts no fiber, and `tui.pairing` turns it off.
 */
export const tuiBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'tui',
    description:
      'Terminal channel: a running `notre tui` pairs itself, and an agent drives its screens, threads, composer and palette actions through the terminal’s own registry.',
    enabledByDefault: true,
    config: TuiMcpOptions,
    manifest: { tags: ['ui'], area: 'general', name: 'Terminal channel', hosts: ['tui'], capabilities: { operations: ['tui.*'] } },
    load: async config => [(await loadPlugin('@notrecode/tui-mcp')).makeTuiMcpPlugin(config)],
  })
