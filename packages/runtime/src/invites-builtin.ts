import { InvitesOptions } from '@notrecode/invites/settings'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Invitations into a thread (`invites.*`): a browser link for one person or anyone with the link, a viewer or a member
 * role, who joined, and a revocation that removes the guest grant before it ends anything else. It owns no policy: the
 * grant is `threads.share`, the credential `web.guestLogin`, the names `participants`, and the members rule decides every
 * guest call. On by default (invite-collab lead decision, 2026-11-26): setup does no I/O and starts no fiber, and its
 * tables appear with the first invitation, so an installation that never invites pays nothing.
 */
export const invitesBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'invites',
    description:
      'Invitations into a thread: a browser link for one person or anyone, a viewer or member role, who joined, and a revocation that removes access first.',
    enabledByDefault: true,
    config: InvitesOptions,
    manifest: {
      tags: ['collaboration', 'security'],
      area: 'general',
      name: 'Invites',
      // The grant, the browser link, the guest's name and the rule that holds a guest to one thread.
      requires: { plugins: ['threads', 'members', 'web-app', 'web-auth', 'participants'] },
      capabilities: { operations: ['invites.*'] },
    },
    // Imported lazily: a boot that never invites never evaluates the plugin, and its tables migrate on the first call.
    load: async config => [(await loadPlugin('@notrecode/invites')).makeInvitesPlugin(config)],
  })
