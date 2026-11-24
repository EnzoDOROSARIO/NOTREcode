import { Runtime } from '@maocode/runtime'
import { Effect, Option } from 'effect'
import { cliErrors } from '../errors.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { whenStopped } from '../stop.ts'

export interface ServeOptions {
  readonly port: number | undefined
}

/**
 * Prints the address and stays up, hot-reloading plugin files as `plugins.load` says (default `watch`). Always the runtime's server profile: `server.host` / `server.port` from config, or
 * `--port` through the profile's `server` override, so the exposure list and token resolution have one owner.
 */
export const runServe = (options: ServeOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        // Each hot reload rewrites the generated-command manifest, so the next `mao --help` shows what changed.
        yield* Effect.forkChild(exposedManifest.follow(kernel))
        const out = yield* Output
        const runtime = yield* Runtime
        const running = Option.getOrNull(runtime.server)
        if (running === null)
          return yield* cliErrors.failure(
            'the server profile did not bind an address',
            'Set server.port in ~/.maocode/config.json, or pass --port to bind another port.',
          )
        yield* out.line(running.url)
        yield* out.line(running.wsUrl)
        return yield* Effect.scoped(whenStopped)
      }),
    { mode: 'server', pluginLoad: 'config', ...(options.port === undefined ? {} : { server: { port: options.port } }) },
  )
