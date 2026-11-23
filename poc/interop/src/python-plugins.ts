import { fileURLToPath } from 'node:url'
import type { Plugin } from '@maocode/kernel'
import { noteOperations } from './contracts.ts'
import { type StdioConnection, stdioPlugin } from './stdio-plugin-host.ts'

export const pythonDir = fileURLToPath(new URL('./python/', import.meta.url))
export const textPluginScript = `${pythonDir}text_plugin.py`

export const pyTextPlugin = (
  options: { readonly script?: string; readonly version?: string; readonly onConnected?: (connection: StdioConnection) => void } = {},
): Plugin =>
  stdioPlugin({
    id: 'py-text',
    version: options.version ?? '1.0.0',
    command: 'python3',
    args: ['-u', options.script ?? textPluginScript],
    env: { PYTHONPATH: pythonDir },
    contracts: noteOperations,
    ...(options.onConnected ? { onConnected: options.onConnected } : {}),
  })
