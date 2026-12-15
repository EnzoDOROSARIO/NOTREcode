import { Clock, Deferred, Duration, Effect, Exit, Option, Ref, Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TunnelFailed, type TunnelProvider } from './contracts.ts'

/**
 * One tunnel program in the foreground, owned by a Scope: closing the Scope kills it, and with it the public URL. Both
 * commands stop publishing when their process exits (no `--bg`, no named tunnel, no persisted serve config), so a crash
 * of `notre serve` cannot leave this machine on the internet (golden rule 13). Adapted from dshfiles' thread-share
 * `tunnel.ts` (MIT), on `effect/process` instead of `node:child_process`.
 */

/** The URL each program prints once its tunnel accepts traffic. */
const publicUrlOf = {
  'tailscale-funnel': /https:\/\/[a-z0-9.-]+\.ts\.net(?::\d+)?/u,
  cloudflared: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/u,
} satisfies Record<TunnelProvider, RegExp>

/** Tailscale prints a one-click page of its admin console when the tailnet has not allowed Funnel (or HTTPS) yet. */
const approvalLink = /https:\/\/login\.tailscale\.com\/\S+/u

const OUTPUT_TAIL = 8_192

const argumentsOf = (options: { readonly provider: TunnelProvider; readonly port: number; readonly funnelPort: number }): ReadonlyArray<string> =>
  options.provider === 'cloudflared'
    ? ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${String(options.port)}`]
    : ['funnel', '--yes', `--https=${String(options.funnelPort)}`, `http://127.0.0.1:${String(options.port)}`]

/** The last line a program printed, with URLs and home paths taken out, for the failure message. */
const lastLine = (tail: string): string | undefined => {
  const line = tail
    .trim()
    .split('\n')
    .at(-1)
    ?.replace(/https?:\/\/\S+/gu, '<url>')
    .replace(/\/(?:Users|home)\/\S+/gu, '<path>')
    .slice(0, 200)
  return line === undefined || line === '' ? undefined : line
}

const toolOf = (provider: TunnelProvider) => (provider === 'cloudflared' ? 'cloudflared' : 'tailscale')

export const notInstalled = (provider: TunnelProvider) =>
  provider === 'cloudflared'
    ? new TunnelFailed({
        reason: 'not-installed',
        message: 'neither Tailscale nor cloudflared is on this machine, so nothing can carry a public URL',
        hint: 'Install one and restart `notre serve`: Tailscale (then `tailscale up`), or cloudflared (`brew install cloudflared`, or add `pkgs.cloudflared` to your Nix profile; `comma cloudflared --version` checks it runs).',
      })
    : new TunnelFailed({
        reason: 'not-installed',
        message: 'tailscale is not on this machine',
        hint: 'Install Tailscale and run `tailscale up`, or pick cloudflared with `notre tunnel start --provider cloudflared --remote`.',
      })

const exited = (provider: TunnelProvider, tail: string) => {
  const detail = lastLine(tail)
  const tool = toolOf(provider)
  return new TunnelFailed({
    reason: 'exited',
    message: `${tool} stopped before it printed a public URL${detail === undefined ? '' : `: ${detail}`}`,
    hint:
      provider === 'tailscale-funnel'
        ? 'Run `tailscale funnel status` to see what holds the port, and `tailscale up` if this machine is logged out; or pick cloudflared with `--provider cloudflared`.'
        : 'Run `cloudflared tunnel --url http://127.0.0.1:7340` in a terminal to see why, then retry.',
  })
}

export interface Launched {
  readonly scope: Scope.Closeable
  readonly url: string
  readonly provider: TunnelProvider
  readonly startedAt: number
}

/**
 * Starts `binary` and resolves once it printed its public URL. A Funnel the tailnet has not allowed fails `funnel-off`
 * with Tailscale's own one-click link; an early exit fails `exited`; silence past `readySeconds` fails `timeout`. Every
 * failure closes the Scope, so nothing keeps running.
 */
export const launch = Effect.fn('tunnel launch', { kind: 'client' })(function* (options: {
  readonly provider: TunnelProvider
  readonly binary: string
  readonly port: number
  readonly funnelPort: number
  readonly readySeconds: number
}) {
  yield* Effect.annotateCurrentSpan({ 'tunnel.provider': options.provider, 'process.executable.name': toolOf(options.provider) })
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const scope = yield* Scope.make()
  return yield* Effect.gen(function* () {
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(options.binary, [...argumentsOf(options)], {
          extendEnv: true,
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          forceKillAfter: '3 seconds',
        }),
      )
      .pipe(Effect.mapError(() => notInstalled(options.provider)))
    const ready = yield* Deferred.make<string, TunnelFailed>()
    const tail = yield* Ref.make('')
    const watch = (stream: Stream.Stream<Uint8Array, unknown>) =>
      stream.pipe(
        Stream.decodeText(),
        Stream.runForEach(chunk =>
          Effect.gen(function* () {
            const output = yield* Ref.updateAndGet(tail, current => (current + chunk).slice(-OUTPUT_TAIL))
            const url = publicUrlOf[options.provider].exec(output)?.[0]
            if (url !== undefined) return yield* Deferred.succeed(ready, url)
            const link = approvalLink.exec(output)?.[0]
            if (link !== undefined && options.provider === 'tailscale-funnel')
              yield* Deferred.fail(
                ready,
                new TunnelFailed({
                  reason: 'funnel-off',
                  message: 'Tailscale Funnel is not turned on for this tailnet yet',
                  hint: `Open ${link}, allow Funnel for this machine (one click, as the tailnet admin), then start it again.`,
                  link,
                }),
              )
          }),
        ),
        Effect.ignore,
      )
    yield* Effect.forkScoped(watch(handle.stdout))
    yield* Effect.forkScoped(watch(handle.stderr))
    yield* Effect.forkScoped(
      Effect.ignore(handle.exitCode).pipe(Effect.andThen(Effect.flatMap(Ref.get(tail), output => Deferred.fail(ready, exited(options.provider, output))))),
    )
    const printed = yield* Deferred.await(ready).pipe(
      Effect.timeoutOption(Duration.seconds(options.readySeconds)),
      Effect.flatMap(
        Option.match({
          onSome: Effect.succeed,
          onNone: () =>
            Effect.fail(
              new TunnelFailed({
                reason: 'timeout',
                message: `${toolOf(options.provider)} printed no public URL within ${String(options.readySeconds)} s`,
                hint: 'Check this machine is online, then retry; `tunnel.readySeconds` gives a slow network longer.',
              }),
            ),
        }),
      ),
    )
    const startedAt = yield* Clock.currentTimeMillis

    return { scope, url: printed.replace(/\/$/u, ''), provider: options.provider, startedAt } satisfies Launched
  }).pipe(
    Effect.provideService(Scope.Scope, scope),
    Effect.onError(() => Scope.close(scope, Exit.void)),
  )
})
