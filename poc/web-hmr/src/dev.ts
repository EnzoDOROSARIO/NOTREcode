import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { foldkit } from '@foldkit/vite-plugin'
import { makeKernel } from '@maocode/kernel'
import { Console, Effect, Layer, Path, Stream, SubscriptionRef } from 'effect'
import { Command, Flag } from 'effect/cli'
import * as Digest from 'effect/crypto/Digest'
import { createServer } from 'vite'
import { makeHotPlugins } from '../../hmr/src/hot-plugins.ts'
import type { Thread } from './contracts.ts'
import { serveKernel } from './kernel-server.ts'
import { makeThreadsPlugin } from './threads-plugin.ts'

const packageDirectory = `${import.meta.dirname}/..`

/**
 * One dev session: a kernel whose extra plugins come from a watched `*.plugin.ts` directory, served over WebSocket,
 * and a Vite dev server for the Foldkit UI. The page reads the kernel URL from an injected meta tag and connects directly:
 * a Vite proxy logs a reset on every live reload and adds a hop.
 */
export const startDev = Effect.fn('dev start')(function* (options: {
  readonly pluginDirectory: string
  readonly historyDirectory: string
  readonly port: number
}) {
  const root = (yield* Path.Path).resolve(packageDirectory)
  const store = yield* SubscriptionRef.make<ReadonlyArray<Thread>>([])
  const base = [makeThreadsPlugin(store)]
  const kernel = yield* makeKernel(base)
  const hot = yield* makeHotPlugins({ kernel, directory: options.pluginDirectory, historyDirectory: options.historyDirectory, base })
  const first = yield* hot.reload
  yield* Effect.logInfo('plugins loaded', first)
  yield* hot.watch.pipe(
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

const dev = Command.make(
  'dev',
  {
    plugins: Flag.String('plugins').pipe(Flag.withDefault(`${packageDirectory}/plugins`)),
    history: Flag.String('history').pipe(Flag.withDefault(`${packageDirectory}/.runtime/history`)),
    port: Flag.Int('port').pipe(Flag.withDefault(5173)),
  },
  flags =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const started = yield* startDev({ pluginDirectory: path.resolve(flags.plugins), historyDirectory: path.resolve(flags.history), port: flags.port })
      yield* Console.log(`READY ${JSON.stringify({ url: started.url, kernelUrl: started.kernelUrl })}`)
      return yield* Effect.never
    }).pipe(Effect.scoped),
)

if (import.meta.main) {
  Command.run(dev, { version: '0.0.0' }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)), NodeRuntime.runMain)
}
