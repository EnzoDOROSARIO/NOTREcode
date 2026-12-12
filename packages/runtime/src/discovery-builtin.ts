import { DiscoverySettings } from '@notrecode/discovery/settings'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Public discovery over federation (`discovery.*`). Off by default: nothing is published until the installation lists the
 * kinds it offers in `discovery.publish`, and nothing is searched until a peer url is in `discovery.peers`. Entries are
 * signed with the installation key, expire on their TTL and can be revoked.
 */
export const discoveryBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'discovery',
    description:
      'Public discovery: opt-in, installation-signed, expiring and revocable entries for agents, skills, packs and compute offers; other installations search them over federation.',
    enabledByDefault: false,
    config: DiscoverySettings,
    manifest: { tags: ['remote', 'experimental'], area: 'advanced', name: 'Discovery', capabilities: { operations: ['discovery.*'] } },
    load: async config => [(await loadPlugin('@notrecode/discovery')).makeDiscoveryPlugin(config)],
  })
