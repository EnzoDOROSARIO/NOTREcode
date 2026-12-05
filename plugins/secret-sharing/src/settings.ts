import { Schema } from 'effect'

export const SecretSharingOptions = Schema.Struct({
  owners: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isNonEmpty()))).annotate({
    description: 'The participants a run on another machine must be rooted at to resolve a secret here. Default: ["local"], the owner on each machine.',
  }),
  leaseTtlMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 604_800_000 }))).annotate({
    description: 'How long one run resolution stays live before the worker must ask again. Default: 24 hours.',
  }),
  retryMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 600_000 }))).annotate({
    description: 'How often a worker asks again while the owner machine is unreachable. Default: 5 seconds.',
  }),
  waitMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 86_400_000 }))).annotate({
    description: 'How long a worker waits for an unreachable owner machine before the run fails. Default: 10 minutes.',
  }),
  leaseCheckMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))).annotate({
    description: 'How often a running process checks that its lease is still live; a revoked grant stops it at the next check. Default: 30 seconds.',
  }),
})
export type SecretSharingOptions = typeof SecretSharingOptions.Type
