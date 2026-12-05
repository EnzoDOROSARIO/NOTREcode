import { Effect, Option, Schema } from 'effect'
import type { Kernel } from '@maocode/kernel'
import { type TailscaleCall, type TailscaleOutput } from './cli.ts'
import { type Machine, ServeNotOurs, ServeNotServing, ServePortInUse, TailscaleUnavailable } from './contracts.ts'
import { serveHint } from './hints.ts'
import type { TailscaleSettings } from './options.ts'

/**
 * `tailscale serve` for this installation's `mao serve` only. Three rules hold in every branch: the plugin never runs
 * `funnel`, it never replaces an entry whose `/` proxies another target, and `stop` removes only an entry that proxies
 * this port. A started entry then persists in tailscaled like `mao servers add` persists a server: it is the user's, and
 * `serve.status` and the doctor keep showing it.
 */

/** `tailscale serve status --json`, with the fields this plugin reads. Unknown fields are ignored. */
const ServeJson = Schema.Struct({
  Web: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        Handlers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ Proxy: Schema.optionalKey(Schema.String) }))),
      }),
    ),
  ),
  /** `host:port → true` for each port a Funnel publishes: read-only information, never something this plugin sets. */
  AllowFunnel: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
})
type ServeJson = typeof ServeJson.Type

const decodeServeJson = Schema.decodeUnknownOption(Schema.fromJsonString(ServeJson))

const unavailable = (reason: TailscaleUnavailable['reason'], message: string, hint: string) => new TailscaleUnavailable({ reason, message, hint })

const failed = (output: TailscaleOutput, verb: string): TailscaleUnavailable =>
  unavailable(
    'failed',
    `tailscale serve ${verb} exited with ${output.exitCode}: ${output.stderr.trim() || output.stdout.trim() || 'no output'}`,
    serveHint(`${output.stderr}\n${output.stdout}`),
  )

/** The last `:` splits a host from its port (`box-a.tail0000.ts.net:8444`, `[fd7a::1]:443`). */
const hostAndPort = (key: string): readonly [string, number] => {
  const index = key.lastIndexOf(':')
  if (index === -1) return [key, 443]
  const port = Number(key.slice(index + 1))
  return Number.isInteger(port) ? [key.slice(0, index), port] : [key, 443]
}

interface ServeStatus {
  readonly entries: ReadonlyArray<{ readonly httpsPort: number; readonly url: string; readonly target: string }>
  readonly funnelOn: boolean
}

/** Every HTTPS entry Tailscale serves, sorted by port: the URL it answers on and what its `/` handler proxies. */
const decodeServeStatus = (raw: string): Effect.Effect<ServeStatus, TailscaleUnavailable> => {
  const decoded = decodeServeJson(raw)
  if (Option.isNone(decoded))
    return Effect.fail(
      unavailable(
        'failed',
        '`tailscale serve status --json` printed something that is not its status JSON',
        'Run `tailscale serve status --json` by hand to see what it prints; a wrapper script or an older tailscale is the usual cause.',
      ),
    )
  const status: ServeJson = decoded.value
  const entries = Object.entries(status.Web ?? {}).map(([key, web]) => {
    const [host, httpsPort] = hostAndPort(key)
    return {
      httpsPort,
      url: `https://${host}${httpsPort === 443 ? '' : `:${httpsPort}`}`,
      target: web.Handlers?.['/']?.Proxy ?? '',
    }
  })
  return Effect.succeed({
    entries: [...entries].sort((left, right) => left.httpsPort - right.httpsPort),
    funnelOn: Object.values(status.AllowFunnel ?? {}).some(Boolean),
  })
}

export interface ServeDeps {
  /** The CLI runner with its spawner already provided: every serve call answers with `Kernel` only. */
  readonly runCli: (call: TailscaleCall) => Effect.Effect<TailscaleOutput, TailscaleUnavailable>
  readonly settings: TailscaleSettings
  /** This installation's `mao serve` port, read per call (`server.port`), so a restart on another port is seen. */
  readonly serverPort: Effect.Effect<number | undefined, never, Kernel>
  /** This machine as the tailnet names it, for the URL a start answers. */
  readonly self: Effect.Effect<Machine, TailscaleUnavailable>
}

const call = (label: string, args: ReadonlyArray<string>, timeoutSeconds: number): TailscaleCall => ({ label, args, timeoutSeconds })

export const makeServe = (deps: ServeDeps) => {
  const { runCli, settings } = deps

  const readStatus = () =>
    Effect.gen(function* () {
      const output = yield* runCli(call('serve status', ['serve', 'status', '--json'], settings.timeoutSeconds))
      if (output.exitCode !== 0) return yield* Effect.fail(failed(output, 'status'))
      const status = yield* decodeServeStatus(output.stdout)
      const port = yield* deps.serverPort
      const mine = `http://127.0.0.1:${port ?? 0}`
      return {
        funnelOn: status.funnelOn,
        entries: status.entries.map(entry => ({ ...entry, mine: port !== undefined && entry.target === mine })),
      }
    })

  const status = () => readStatus()

  const urlOf = (dnsName: string, httpsPort: number) => `https://${dnsName}${httpsPort === 443 ? '' : `:${httpsPort}`}`

  const start = (input: { readonly httpsPort?: number | undefined }) =>
    Effect.gen(function* () {
      const port = yield* deps.serverPort
      if (port === undefined)
        return yield* Effect.fail(
          new ServeNotServing({
            message: 'this installation is not serving a page, so there is nothing to put on the tailnet',
            hint: 'Start it with `mao serve --port 7340`, or set `server.port` to the port it serves on, then retry.',
          }),
        )
      const httpsPort = input.httpsPort ?? settings.serveHttpsPort
      const current = yield* readStatus()
      const existing = current.entries.find(entry => entry.httpsPort === httpsPort)
      // Already ours: the status entry already carries the URL, so a retry runs no command at all.
      if (existing !== undefined && existing.mine) return { url: existing.url }
      if (existing !== undefined)
        return yield* Effect.fail(
          new ServePortInUse({
            httpsPort,
            target: existing.target,
            message: `:${httpsPort} already serves ${existing.target || 'another handler'}`,
            hint: `Retry with --https-port ${httpsPort === 8444 ? 8445 : 8444}, or remove that entry with \`tailscale serve --https=${httpsPort} off\` if it is yours.`,
          }),
        )
      const output = yield* runCli(call('serve start', ['serve', '--bg', '--yes', `--https=${httpsPort}`, `http://127.0.0.1:${port}`], settings.timeoutSeconds))
      if (output.exitCode !== 0) return yield* Effect.fail(failed(output, 'start'))
      const self = yield* deps.self
      return { url: urlOf(self.dnsName, httpsPort) }
    }).pipe(Effect.withSpan('tailscale serve start', { attributes: { httpsPort: input.httpsPort ?? settings.serveHttpsPort } }))

  const stop = (input: { readonly httpsPort?: number | undefined }) =>
    Effect.gen(function* () {
      const httpsPort = input.httpsPort ?? settings.serveHttpsPort
      const current = yield* readStatus()
      const existing = current.entries.find(entry => entry.httpsPort === httpsPort)
      if (existing === undefined) return { stopped: false }
      if (!existing.mine)
        return yield* Effect.fail(
          new ServeNotOurs({
            httpsPort,
            target: existing.target === '' ? null : existing.target,
            message: `:${httpsPort} serves ${existing.target || 'another handler'}, not this maocode, so it was left alone`,
            hint: `Remove it yourself if it is yours: \`tailscale serve --https=${httpsPort} off\`.`,
          }),
        )
      const output = yield* runCli(call('serve stop', ['serve', `--https=${httpsPort}`, 'off'], settings.timeoutSeconds))
      if (output.exitCode !== 0) return yield* Effect.fail(failed(output, 'stop'))
      return { stopped: true }
    }).pipe(Effect.withSpan('tailscale serve stop', { attributes: { httpsPort: input.httpsPort ?? settings.serveHttpsPort } }))

  return { status, start, stop }
}
