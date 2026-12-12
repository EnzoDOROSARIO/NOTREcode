import { Schema } from 'effect'

/** `plugins.builtin.tunnel.config`, decoded once; everything optional, so a boot with no config runs both programs from `PATH`. */
export const TunnelOptions = Schema.Struct({
  provider: Schema.optionalKey(Schema.Literals(['auto', 'tailscale-funnel', 'cloudflared'])).annotate({
    description:
      'The tunnel Make reachable starts: `auto` takes the first usable of Tailscale Funnel and cloudflared; `tailscale-funnel` or `cloudflared` always that one. `notre tunnel status` says which can start here.',
    default: 'auto',
  }),
  tailscaleBinary: Schema.optionalKey(Schema.String).annotate({
    description: 'The tailscale program Funnel runs through. Default: `tailscale` from `PATH`, then the macOS app.',
  }),
  cloudflaredBinary: Schema.optionalKey(Schema.String).annotate({
    description: 'The cloudflared program a quick tunnel runs through. Default: `cloudflared` from `PATH`.',
  }),
  funnelHttpsPort: Schema.optionalKey(Schema.Literals([443, 8443, 10000])).annotate({
    description:
      'The public HTTPS port Funnel answers on (Tailscale allows 443, 8443 and 10000). Unset: the first of 8443, 10000 and 443 no `tailscale serve` entry holds.',
  }),
  readySeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 300 }))).annotate({
    description: 'How long a tunnel may take to print its public URL before the start fails. Default 45.',
  }),
})
export type TunnelOptions = typeof TunnelOptions.Type
