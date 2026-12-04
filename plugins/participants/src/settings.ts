import { Schema } from 'effect'

/**
 * The plugin configuration (`plugins.builtin.participants.config`), schema-only so the runtime reads it without loading
 * the plugin. Every field has a default: enabling profiles needs nothing else.
 */

const Bytes = Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 262_144 }))

export const ParticipantsOptions = Schema.Struct({
  /** The largest avatar accepted, in bytes. Default 65 536 (64 KiB). */
  maxAvatarBytes: Schema.optionalKey(Bytes).annotate({ description: 'The largest avatar accepted, in bytes. Default 65 536 (64 KiB).' }),
  /** How many peer profiles are kept; the oldest announcement is evicted first. Default 1 000. */
  maxPeerProfiles: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
    description: 'How many peer profiles are kept; the oldest announcement is evicted first. Default 1 000.',
  }),
  /**
   * Store an avatar a peer announces. Pushed by a capability holder, never fetched; a client that does not store it
   * shows initials and color instead. Default true.
   */
  acceptPeerAvatars: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Store an avatar a peer announces. Pushed by a capability holder, never fetched; a client that does not store it shows initials and color instead. Default true.',
    default: true,
  }),
})
export type ParticipantsOptions = typeof ParticipantsOptions.Type

export interface ParticipantsSettings {
  readonly maxAvatarBytes: number
  readonly maxPeerProfiles: number
  readonly acceptPeerAvatars: boolean
}

export const settingsOf = (options: ParticipantsOptions): ParticipantsSettings => ({
  maxAvatarBytes: options.maxAvatarBytes ?? 65_536,
  maxPeerProfiles: options.maxPeerProfiles ?? 1_000,
  acceptPeerAvatars: options.acceptPeerAvatars ?? true,
})
