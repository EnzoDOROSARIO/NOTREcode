import { ParticipantsOptions } from './settings.ts'

/**
 * The `participants` built-in entry, as data (the runtime builds the registry entry from it, `distribution-entries.ts`).
 * On by default: setup does no I/O and scans nothing; `$USER` is read once and the tables appear with the first profile read.
 */
export const participantsBuiltin = {
  id: 'participants',
  description: 'Display names, kind badges, colors and avatars for every participant, with a nickname each viewer picks.',
  enabledByDefault: true,
  config: ParticipantsOptions,
  manifest: {
    tags: ['collaboration'] as const,
    area: 'general' as const,
    name: 'Participants',
    capabilities: {
      operations: [
        'participants.get',
        'participants.resolve',
        'participants.set',
        'participants.setFor',
        'participants.nickname',
        'participants.list',
        'participants.avatar',
        'participants.announce',
      ],
    },
  },
  load: async (config: ParticipantsOptions) => [(await import('./plugin.ts')).makeParticipantsPlugin(config)],
}
