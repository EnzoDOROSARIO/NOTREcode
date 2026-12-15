import { contribute, contributeEach } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Config, Effect, Exit, FileSystem, Option, Path, Schema, Scope, Stream, SynchronizedRef } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TunnelFailed, type TunnelProvider, type TunnelStatus, tunnelStart, tunnelStatus, tunnelStop } from './contracts.ts'
import { launch, type Launched, notInstalled } from './launch.ts'
import { TunnelOptions } from './options.ts'

/** Where the two programs usually live besides `PATH`: the macOS Tailscale app and Homebrew on both architectures. */
const extraLocations = {
  tailscale: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'],
  cloudflared: ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared'],
} satisfies Record<'tailscale' | 'cloudflared', ReadonlyArray<string>>

/** `tailscale status --json`, as far as whether Funnel can start goes: connected, and the tailnet's `funnel` node attribute. */
const TailnetStatus = Schema.fromJsonString(
  Schema.Struct({
    BackendState: Schema.optionalKey(Schema.String),
    Self: Schema.optionalKey(Schema.Struct({ CapMap: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))) })),
  }),
)

/** `tailscale serve status --json`, as far as the HTTPS ports already taken go. */
const ServeStatus = Schema.fromJsonString(Schema.Struct({ TCP: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) }))

/** The ports Funnel may publish on, in the order tried: 443 last, since a `tailscale serve` most often holds it. */
const funnelPorts = [8443, 10000, 443] as const

const RuntimeServer = Schema.Struct({
  server: Schema.NullOr(Schema.Struct({ url: Schema.String })),
  plugins: Schema.Struct({ builtin: Schema.Array(Schema.String) }),
})

interface Active extends Launched {
  readonly startedBy: string
}

const notServing = () =>
  new TunnelFailed({
    reason: 'not-serving',
    message: 'this process is not `notre serve`, so a tunnel would stop the moment the command exits',
    hint: 'Start it on the running server: `notre tunnel start --remote`, or Turn on under General access in the web Share menu.',
  })

const signInOff = () =>
  new TunnelFailed({
    reason: 'sign-in-off',
    message: 'sign-in is off, so nobody arriving from the internet could sign in or use an invitation',
    hint: 'Turn sign-in on with `notre plugins enable web-auth`, then retry.',
  })

/**
 * The public URL of this `notre serve`: one tunnel at a time, started only when a person asks (tunnel.start), owned by
 * them, and stopped by tunnel.stop or when the server stops. The tunnel delivers internet traffic to 127.0.0.1, which the
 * server treats as remote (its tunnel headers): every visitor signs in or holds an invitation, never the owner's page.
 */
export const makeTunnelPlugin = (options: TunnelOptions = {}) =>
  definePlugin({
    id: 'tunnel',
    version: '0.1.0',
    operations: [tunnelStatus, tunnelStart, tunnelStop],
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(TunnelOptions)(options)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const active = yield* SynchronizedRef.make(Option.none<Active>())

      /** The program to run: the configured one, else the first `PATH` entry or usual location that exists. */
      const find = (tool: 'tailscale' | 'cloudflared') =>
        Effect.gen(function* () {
          const configured = tool === 'tailscale' ? settings.tailscaleBinary : settings.cloudflaredBinary
          const searchPath = yield* Config.option(Config.String('PATH')).pipe(Effect.orElseSucceed(() => Option.none<string>()))
          const directories = Option.getOrElse(searchPath, () => '')
            .split(path.sep === '\\' ? ';' : ':')
            .filter(directory => directory !== '')
          const candidates = configured === undefined ? [...directories.map(directory => path.join(directory, tool)), ...extraLocations[tool]] : [configured]
          for (const candidate of candidates) if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return Option.some(candidate)

          return Option.none<string>()
        })

      /** One short `tailscale` read: its whole stdout, or none when it did not answer within five seconds. */
      const readTailscale = (binary: string, args: ReadonlyArray<string>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(ChildProcess.make(binary, [...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' }))
            const text = yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString)

            return text.slice(Math.max(0, text.indexOf('{')))
          }),
        ).pipe(
          Effect.timeoutOption('5 seconds'),
          Effect.orElseSucceed(() => Option.none<string>()),
        )

      /** Whether Funnel can start now, and why: what makes it usable, or the step it needs. */
      const funnelWhy = (binary: string) =>
        Effect.gen(function* () {
          const raw = yield* readTailscale(binary, ['status', '--json'])

          const status = Option.flatMap(raw, text => Schema.decodeUnknownOption(TailnetStatus)(text))
          if (Option.isNone(status)) return { usable: false, why: 'Tailscale did not answer: open the Tailscale app, or run `tailscale up`' }
          if (status.value.BackendState !== 'Running') return { usable: false, why: 'Tailscale is not connected: run `tailscale up`' }
          const caps = Object.keys(status.value.Self?.CapMap ?? {})
          return caps.some(cap => cap === 'funnel' || cap.endsWith('/cap/funnel'))
            ? { usable: true, why: 'Tailscale is connected and this tailnet allows Funnel' }
            : { usable: false, why: 'Funnel is not allowed on this tailnet yet' }
        }).pipe(Effect.withSpan('tunnel funnel probe'))

      /** Every tunnel this machine has, Funnel first: its program, whether it can start now, and why. */
      const probe = Effect.gen(function* () {
        const [tailscale, cloudflared] = yield* Effect.all([find('tailscale'), find('cloudflared')], { concurrency: 'unbounded' })
        const funnel = Option.isNone(tailscale) ? { usable: false, why: 'Tailscale is not installed' } : yield* funnelWhy(tailscale.value)

        return [
          { id: 'tailscale-funnel' as const, binary: Option.getOrNull(tailscale), ...funnel },
          {
            id: 'cloudflared' as const,
            binary: Option.getOrNull(cloudflared),
            usable: Option.isSome(cloudflared),
            why: Option.isSome(cloudflared) ? 'cloudflared is installed' : 'cloudflared is not installed',
          },
        ]
      })

      type Probed = Effect.Success<typeof probe>[number]

      /**
       * The order tunnel.start tries: the one asked for (or `tunnel.provider`); with `auto` the usable ones, Funnel first,
       * then an installed Funnel that needs allowing, so its start answers Tailscale's one-click page instead of nothing.
       */
      const orderOf = (wanted: 'auto' | TunnelProvider, probed: ReadonlyArray<Probed>): ReadonlyArray<Probed> => {
        const installed = probed.filter(each => each.binary !== null)
        if (wanted !== 'auto') return installed.filter(each => each.id === wanted)
        const usable = installed.filter(each => each.usable)
        return usable.length > 0 ? usable : installed.filter(each => each.id === 'tailscale-funnel')
      }

      const statusOf = (probed: ReadonlyArray<Probed>) =>
        Effect.gen(function* () {
          const running = Option.getOrUndefined(yield* SynchronizedRef.get(active))

          return {
            url: running?.url ?? null,
            provider: running?.provider ?? null,
            startedBy: running?.startedBy ?? null,
            startedAt: running?.startedAt ?? null,
            providers: probed.map(each => ({ id: each.id, usable: each.usable, why: each.why })),
            preferred: orderOf(settings.provider ?? 'auto', probed)[0]?.id ?? null,
          } satisfies TunnelStatus
        })

      const status = Effect.flatMap(probe, statusOf).pipe(Effect.withSpan('tunnel status'))

      const close = (current: Option.Option<Active>) => (Option.isSome(current) ? Scope.close(current.value.scope, Exit.void) : Effect.void)

      /** The serving port, or why this process may not hold a tunnel. */
      const servingPort = Effect.gen(function* () {
        const kernel = yield* Kernel
        const info = yield* kernel.invokeEncoded('runtime.info', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(RuntimeServer)), Effect.orDie)
        if (info.server === null) return yield* notServing()
        if (!info.plugins.builtin.includes('web-auth')) return yield* signInOff()

        return Number(new URL(info.server.url).port)
      })

      /**
       * The Funnel port: the configured one, else the first of 8443, 10000, 443 no `tailscale serve` entry holds, so a
       * Funnel never replaces somebody's tailnet-only serve. Unknown (the status read failed) falls back to 8443.
       */
      const funnelPort = (binary: string) =>
        Effect.gen(function* () {
          if (settings.funnelHttpsPort !== undefined) return settings.funnelHttpsPort
          const taken = yield* Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* spawner.spawn(
                ChildProcess.make(binary, ['serve', 'status', '--json'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' }),
              )
              const text = yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString)
              const status = yield* Schema.decodeUnknownEffect(ServeStatus)(text.slice(Math.max(0, text.indexOf('{'))))

              return Object.keys(status.TCP ?? {})
            }),
          ).pipe(
            Effect.timeoutOption('5 seconds'),
            Effect.map(Option.getOrElse((): ReadonlyArray<string> => [])),
            Effect.orElseSucceed((): ReadonlyArray<string> => []),
            Effect.withSpan('tunnel funnel ports'),
          )

          return funnelPorts.find(port => !taken.includes(String(port))) ?? 8443
        })

      const start = (input: { readonly provider?: 'auto' | TunnelProvider }) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const port = yield* servingPort
          const probed = yield* probe
          const candidates = orderOf(input.provider ?? settings.provider ?? 'auto', probed)
          yield* SynchronizedRef.updateEffect(active, current =>
            Effect.gen(function* () {
              if (Option.isSome(current)) return current
              if (candidates.length === 0) return yield* notInstalled(input.provider === 'tailscale-funnel' ? 'tailscale-funnel' : 'cloudflared')
              const usable = candidates.flatMap(each => (each.binary === null ? [] : [{ ...each, binary: each.binary }]))
              // The first that publishes wins; a later candidate runs only after the earlier one failed and stopped.
              let failure: TunnelFailed | undefined
              for (const candidate of usable) {
                const launched = yield* Effect.result(
                  launch({
                    provider: candidate.id,
                    binary: candidate.binary,
                    port,
                    funnelPort: candidate.id === 'tailscale-funnel' ? yield* funnelPort(candidate.binary) : 8443,
                    readySeconds: settings.readySeconds ?? 45,
                  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
                )
                if (launched._tag === 'Success') return Option.some({ ...launched.success, startedBy: invocation.participant.id })
                // Funnel's own enable link outranks a later "not installed": it is the one step that fixes the first choice.
                failure = failure?.reason === 'funnel-off' ? failure : launched.failure
              }
              return yield* failure ?? notInstalled('cloudflared')
            }),
          )
          return yield* statusOf(yield* probe)
        }).pipe(Effect.withSpan('tunnel start'))

      const stop = Effect.gen(function* () {
        yield* SynchronizedRef.updateEffect(active, current => Effect.as(close(current), Option.none<Active>()))
        return yield* status
      }).pipe(Effect.withSpan('tunnel stop'))

      // Nothing outlives its owner: the tunnel ends with the plugin's generation, so with `notre serve`.
      yield* Effect.addFinalizer(() => Effect.flatMap(SynchronizedRef.get(active), close))

      return [
        contribute(tunnelStatus).impl({ name: 'tunnel', run: () => status }),
        contribute(tunnelStart).impl({ name: 'tunnel', run: start }),
        contribute(tunnelStop).impl({ name: 'tunnel', run: () => stop }),
        // The one public-origin answer (web-auth's `web.publicOrigin`, selected by id so this plugin loads without it): a
        // running tunnel is where the internet reaches this server, so every copied link follows it.
        contributeEach({
          select: operation => operation.id === 'web.publicOrigin',
          build: () => ({
            phase: 'finalize',
            name: 'tunnel',
            map: (answer: { readonly origin: string | null }) =>
              Effect.map(SynchronizedRef.get(active), current => (Option.isSome(current) ? { origin: current.value.url } : answer)),
          }),
        }),
      ]
    }),
  })
