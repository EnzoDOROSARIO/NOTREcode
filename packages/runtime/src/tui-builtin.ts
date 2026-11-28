import { TuiMcpOptions } from '@maocode/tui-mcp/contracts'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * The terminal channel (`tui.pair`): a running `mao tui` pairs itself on its own authenticated connection and shows the
 * lease in its status line, so an agent can inspect and drive the terminal — the same shape WebMCP gives the browser. On
 * by default: setup does no I/O and starts no fiber, and `plugins.builtin.tui.config.pairing` turns it off.
 */
export const tuiBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'tui',
    description:
      'Terminal channel: a running `mao tui` pairs itself, and an agent drives its screens, threads, composer and palette actions through the terminal’s own registry.',
    enabledByDefault: true,
    config: TuiMcpOptions,
    manifest: {
      name: 'Terminal channel',
      capabilities: { operations: ['tui.*'] },
    },
    load: async config => [(await import('@maocode/tui-mcp')).makeTuiMcpPlugin(config)],
  })
