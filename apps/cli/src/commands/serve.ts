import type { KernelShape } from '@maocode/kernel'
import { Runtime, type RuntimeShape, uiExposure } from '@maocode/runtime'
import { webLogin } from '@maocode/web-app/contracts'
import { Effect, Option, Schema, Stdio } from 'effect'
import { cliErrors } from '../errors.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { Output, type OutputShape } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { whenStopped } from '../stop.ts'

export interface ServeOptions {
  readonly port: number | undefined
}

/** What `web.login` answers: the one-use link, its terminal QR code, and what the person must fix before it works. */
type LoginLink = Schema.Schema.Type<typeof webLogin.output>

/** The `@ui` exposure the served page needs; this is the plugin's own wording, said here when no link is minted. */
const uiExposureHint = 'the served page needs "@ui" in server.expose: mao config set server.expose \'["@default","@ui"]\''

const clockOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/**
 * The one-use login link, minted on demand (`mao web login`). A run without a terminal gets the address and the command
 * instead: a code printed into a log or a pipe is a credential in a file, and the page's own sign-in screen says the same.
 */
const minted = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const out = yield* Output
    return yield* kernel.invoke(webLogin, {}).pipe(
      Effect.map(Option.some<LoginLink>),
      // The built-in is off (`plugins.builtin.web-app.enabled: false`) or an older installation lacks it: nothing to announce.
      Effect.catchTag('ResolutionError', error => (error.kind === 'UnknownOperation' ? Effect.succeed(Option.none<LoginLink>()) : Effect.fail(error))),
      Effect.catchTag('WebFailure', failure => Effect.as(out.status(`web UI: no login link: ${failure.message} ${failure.hint}`), Option.none<LoginLink>())),
    )
  })

/** Prints the way in: a scannable link in a terminal, the address and the command everywhere else. */
const announce = (options: { readonly kernel: KernelShape; readonly runtime: RuntimeShape; readonly url: string; readonly out: OutputShape }) =>
  Effect.gen(function* () {
    const terminal = yield* (yield* Stdio.Stdio).stdoutIsTerminal
    const uiServed = options.runtime.config.server.expose.includes(uiExposure)
    if (!terminal) {
      yield* options.out.line(`web UI: ${options.url} — sign in with: mao web login`)
      if (!uiServed) yield* options.out.status(uiExposureHint)
      return
    }
    const link = yield* minted(options.kernel)
    if (Option.isNone(link)) {
      if (!uiServed) yield* options.out.status(uiExposureHint)
      return
    }
    yield* options.out.line(link.value.qr)
    yield* options.out.line(`web UI: ${link.value.link}  (one use, expires ${clockOf(link.value.expiresAt)})`)
    for (const warning of link.value.warnings) yield* options.out.status(warning)
  })

/**
 * Prints the address and stays up, hot-reloading plugin files as `plugins.load` says (default `watch`). Always the runtime's server profile: `server.host` / `server.port` from config, or
 * `--port` through the profile's `server` override, so the exposure list and token resolution have one owner.
 *
 * A terminal also gets a one-use login link for the web UI (QR code included): the person serving from their laptop should
 * not have to mint a second one. `mao web login` mints another at any time.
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
        yield* announce({ kernel, runtime, url: running.url, out })
        return yield* Effect.scoped(whenStopped)
      }),
    { mode: 'server', pluginLoad: 'config', ...(options.port === undefined ? {} : { server: { port: options.port } }) },
  )
