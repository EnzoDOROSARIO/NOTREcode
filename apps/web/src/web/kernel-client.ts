import { connect } from '@maocode/transport/client'
import { KernelClient } from '@maocode/web-plugin/client'
import { type Effect as EffectType, Effect, Layer, type Option } from 'effect'

export { KernelClient } from '@maocode/web-plugin/client'

/** The transport URL and token come from meta tags the dev entry injects; the browser socket is provided by the entry. */
export const kernelClientLayer = (options: {
  readonly url: string
  readonly token: string
  /** A new credential when a server that took this one's place refuses the old one (`ConnectOptions.renewToken`). */
  readonly renewToken?: EffectType.Effect<Option.Option<string>>
}) =>
  Layer.effect(
    KernelClient,
    connect(options.url, {
      token: options.token,
      ...(options.renewToken === undefined ? {} : { renewToken: options.renewToken }),
      client: { kind: 'web', name: 'maocode web', platform: navigator.platform.slice(0, 40) },
      // A frozen server keeps the socket open: silence for 20 s brings the reconnect bar instead of a green dot (dogfood
      // 2026-12-04 #11).
      heartbeat: { interval: '10 seconds', timeout: '10 seconds' },
    }).pipe(Effect.map(client => KernelClient.of(client))),
  )
