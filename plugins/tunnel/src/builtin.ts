import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect } from 'effect'
import { TunnelOptions } from './options.ts'

/**
 * The `tunnel` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`). On by
 * default because it does nothing until a person asks: no program runs, nothing is published, until tunnel.start.
 */
export const tunnelBuiltin = {
  id: 'tunnel',
  description:
    'A public https URL for this `notre serve`, started only when asked: Tailscale Funnel when this machine is on a tailnet, else a cloudflared quick tunnel. It stops with `notre serve`, and every visitor signs in or holds an invitation.',
  enabledByDefault: true,
  config: TunnelOptions,
  manifest: {
    tags: ['remote', 'integrations'] as const,
    area: 'advanced' as const,
    name: 'Public URL',
    capabilities: { operations: ['tunnel.*'], permissions: ['process'] as const },
  },
  load: async (config: TunnelOptions) => {
    const { makeTunnelPlugin } = await import('./plugin.ts')
    const plugin = makeTunnelPlugin(config)
    const { tunnelStart, tunnelStatus, tunnelStop } = await import('./contracts.ts')
    const status = {
      _tag: 'Text' as const,
      lines: ['{url|default:not reachable from the internet}', '[[{provider} · started {startedAt|time}]]', { each: 'providers', lines: ['{id}: {why}'] }],
    }
    const exposure = whenLoaded(
      exposeTools({
        name: 'tunnel',
        entries: [
          { _tag: 'Tool', operation: tunnelStatus.id, title: 'Public URL', cli: { capabilities: [] }, render: status },
          { _tag: 'Tool', operation: tunnelStart.id, title: 'Make this server reachable from the internet', cli: { capabilities: [] }, render: status },
          { _tag: 'Tool', operation: tunnelStop.id, title: 'Stop the public URL', cli: { capabilities: [] }, render: status },
        ],
      }),
    )
    return [definePlugin({ ...plugin, setup: plugin.setup.pipe(Effect.map(contributions => [...contributions, exposure])) })]
  },
}
