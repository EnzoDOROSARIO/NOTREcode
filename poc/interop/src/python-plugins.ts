import { Effect, Path } from 'effect'
import type { StdioConnection } from './stdio-plugin-host.ts'
import { noteOperations } from './contracts.ts'
import { stdioPlugin } from './stdio-plugin-host.ts'

export const pythonPaths = Effect.gen(function* () {
  const path = yield* Path.Path
  const directory = yield* path.fromFileUrl(new URL('./python/', import.meta.url))
  return { directory, textPluginScript: path.join(directory, 'text_plugin.py') }
}).pipe(Effect.orDie)

export const pyTextPlugin = Effect.fn('py-text define')(function* (
  options: { readonly script?: string; readonly version?: string; readonly onConnected?: (connection: StdioConnection) => void } = {},
) {
  const paths = yield* pythonPaths
  return yield* stdioPlugin({
    id: 'py-text',
    version: options.version ?? '1.0.0',
    command: 'python3',
    args: ['-u', options.script ?? paths.textPluginScript],
    env: { PYTHONPATH: paths.directory },
    contracts: noteOperations,
    ...(options.onConnected ? { onConnected: options.onConnected } : {}),
  })
})
