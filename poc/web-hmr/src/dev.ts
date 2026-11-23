import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { foldkit } from '@foldkit/vite-plugin'
import { makeKernel } from '@maocode/kernel'
import { Effect, Stream, SubscriptionRef } from 'effect'
import { createServer } from 'vite'
import { reloadFrom, watchPlugins } from '../../hmr/src/plugin-loader.ts'
import type { Thread } from './contracts.ts'
import { serveKernel } from './kernel-server.ts'
import { makeThreadsPlugin } from './threads-plugin.ts'

const root = join(import.meta.dirname, '..')

/**
 * One dev session: a kernel whose extra plugins come from a watched `*.plugin.ts` directory, served over WebSocket,
 * and a Vite dev server for the Foldkit UI. The page reads the kernel URL from an injected meta tag and connects directly:
 * a Vite proxy logs a reset on every live reload and adds a hop.
 */
export const startDev = Effect.fn('dev start')(function* (options: { readonly pluginDirectory: string; readonly port: number }) {
  const store = yield* SubscriptionRef.make<ReadonlyArray<Thread>>([])
  const base = [makeThreadsPlugin(store)]
  const kernel = yield* makeKernel(base)
  const first = yield* reloadFrom(kernel, options.pluginDirectory, base)
  yield* Effect.logInfo('plugins loaded', first)
  yield* watchPlugins(kernel, options.pluginDirectory, base).pipe(
    Stream.runForEach(outcome => Effect.logInfo('plugins reloaded', outcome)),
    Effect.forkScoped,
  )
  const server = yield* serveKernel({ kernel })
  const vite = yield* Effect.acquireRelease(
    Effect.promise(() =>
      createServer({
        root,
        configFile: false,
        logLevel: 'warn',
        plugins: [
          foldkit({ devToolsMcpPort: false }),
          { name: 'kernel-url', transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'kernel-url', content: server.wsUrl }, injectTo: 'head' }] },
        ],
        server: { host: '127.0.0.1', port: options.port, strictPort: options.port !== 0 },
      }).then(created => created.listen()),
    ),
    created => Effect.promise(() => created.close()),
  )
  const address = vite.httpServer?.address()
  const port = address !== null && typeof address === 'object' ? address?.port : options.port
  return { url: `http://127.0.0.1:${port}`, kernelUrl: server.wsUrl.replace(/^ws/, 'http') }
})

if (import.meta.main) {
  const flags = parseArgs({ options: { plugins: { type: 'string', default: join(root, 'plugins') }, port: { type: 'string', default: '5173' } } }).values
  Effect.gen(function* () {
    const dev = yield* startDev({ pluginDirectory: flags.plugins, port: Number(flags.port) })
    console.log(`READY ${JSON.stringify({ url: dev.url, kernelUrl: dev.kernelUrl })}`)
    return yield* Effect.never
  }).pipe(Effect.scoped, Effect.runFork)
}
