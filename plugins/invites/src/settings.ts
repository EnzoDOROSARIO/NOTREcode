import { Schema } from 'effect'

/**
 * The plugin configuration (`plugins.builtin.invites.config`): the bounds a person does not have to repeat on every
 * invitation. The lead decision (2026-11-26) fixes the outer bounds: 24 hours by default and 7 days at most, anyone
 * capped at 10 live sign-ins. Nothing here costs anything until the first invitation.
 */

const defaultTtlSeconds = 86_400
const defaultMaxUses = 10
const defaultAuditEvents = 1_000

export const InvitesOptions = Schema.Struct({
  /** How long an invitation link stays redeemable by default. */
  ttlSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 300, maximum: 604_800 })).annotate({
      description: 'How long an invitation link stays redeemable when the invitation does not say: 86400 (24 hours) by default, 604800 (7 days) at most.',
    }),
  ),
  /** How many browser sessions one "anyone with the link" invitation signs in by default. */
  maxUses: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })).annotate({
      description:
        'How many browser sessions an "anyone with the link" invitation signs in by default (1 to 10); a one-person invitation is always a single use.',
    }),
  ),
  /** How many audit events one thread keeps, newest first. */
  auditEvents: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })).annotate({
      description: 'How many invitation audit events one thread keeps, newest first: older ones go when a new event would exceed the bound.',
    }),
  ),
})
export type InvitesOptions = typeof InvitesOptions.Type

export interface ResolvedInvitesOptions {
  readonly ttlSeconds: number
  readonly maxUses: number
  readonly auditEvents: number
}

export const defaultsOf = {
  ttlSeconds: defaultTtlSeconds,
  maxUses: defaultMaxUses,
  auditEvents: defaultAuditEvents,
} as const

export const resolveInvitesOptions = (options: InvitesOptions): ResolvedInvitesOptions => ({
  ttlSeconds: options.ttlSeconds ?? defaultTtlSeconds,
  maxUses: options.maxUses ?? defaultMaxUses,
  auditEvents: options.auditEvents ?? defaultAuditEvents,
})
