import { Schema } from 'effect'

/**
 * The team plugin's configuration (`plugins.builtin.team.config`), schema-only so the runtime and the settings registry
 * read it without loading the plugin. Every field has a default: enabling the team plugin needs nothing else.
 */

/** The setting every layer may carry: installation, project, or one thread. */
export const commitTrailersSetting = 'team.commitTrailers'

/** How long a reconciled grant lasts before the next reconcile renews it (days). */
export const grantTtlSetting = 'team.grantTtlDays'

/** 30 days: a teammate keeps access while the level stays set, and a removed member loses it at once. */
export const defaultGrantTtlDays = 30

/** Turns commit trailers off for one shell, whatever the setting says (`MAOCODE_NO_TRAILERS=1`). */
export const noTrailersEnv = 'MAOCODE_NO_TRAILERS'

/** The trailer key a commit carries back to its thread; a Git trailer, so `git interpret-trailers` reads it. */
export const threadTrailerKey = 'Maocode-Thread'

export const TeamOptions = Schema.Struct({
  /**
   * Off means no trailer at all: a commit lands without a link to its thread, as any commit made outside maocode does.
   * MAOCODE_NO_TRAILERS=1 does the same for one shell without touching the setting.
   */
  commitTrailers: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        'Stamp `Maocode-Thread: mao://<installation key>/thread/<id>` on the commit a workspace snapshot or integrate writes, so a landed commit links back to its thread. Set false — or run with MAOCODE_NO_TRAILERS=1 — to leave commits untagged.',
      default: true,
    }),
  ),
  /**
   * Long enough that a teammate never falls out of a team mid-session, short enough that a leaked capability expires: the
   * reconcile renews a grant inside its last 7 days, so the setting is the ceiling, not the moment access stops.
   */
  grantTtlDays: Schema.optionalKey(
    Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 90 })).annotate({
      description:
        'How many days a capability issued to a teammate lasts before the team reconcile renews it. A grant is renewed inside its last 7 days while the level stays set; a downgrade or a removal revokes it at once.',
      default: defaultGrantTtlDays,
    }),
  ).annotate({
    description:
      'How many days a capability issued to a teammate lasts before the team reconcile renews it. A grant is renewed inside its last 7 days while the level stays set; a downgrade or a removal revokes it at once.',
  }),
})
export type TeamOptions = typeof TeamOptions.Type

/** `MAOCODE_NO_TRAILERS=1` (or `true`) reads as off; unset, empty or `0` leaves the setting in charge. */
export const noTrailersRequested = (value: string | undefined): boolean => value === '1' || value?.toLowerCase() === 'true'
