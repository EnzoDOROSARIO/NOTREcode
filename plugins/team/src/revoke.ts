import { FederatedRequest } from '@notrecode/federation/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesWatch } from '@notrecode/threads/contracts'
import { Clock, Effect, Option, Schedule, Stream } from 'effect'
import type { TeamGrantRow } from './store.ts'

/**
 * A revocation ends the live watches it authorized. A grant from `team.feed` is a federation capability, and the host
 * checks a capability when a call arrives: a `messages.watch` opened under one keeps streaming after the row is
 * revoked, so the plugin that issued it cuts its own streams. The contribution wraps the host's `messages.watch` and
 * re-reads the grant rows it wrote until the row is gone (a removal, a downgrade to `private`, `team.leave`) or expired,
 * then ends the stream with `OperationDenied` — the same refusal the caller's next call would get.
 *
 * Only a peer's stream is watched: a local reader is governed by the membership guards on this installation, and a
 * capability this installation did not issue is another plugin's to revoke.
 */

/** The rows a watch reads: the shares this installation signed, as `shares.list` answers them. */
export interface GrantRows {
  readonly grants: () => Effect.Effect<ReadonlyArray<TeamGrantRow>, unknown, Kernel>
}

/** How often an open watch asks whether its grant still stands. Cheap: one indexed read per live peer stream. */
const revocationPollMillis = 1_000

const revoked = (thread: string, reason: string) =>
  new OperationDenied({
    operationId: messagesWatch.id,
    reason,
    by: 'team',
    hint: `Ask the team owner for the level again (\`notre team feed\`, then the owner sets visibility on ${thread}); a removal or a downgrade revokes it.`,
  })

/** Whether the grant row still stands at `at`: the same row (a new level issues a new capability id) and not expired. */
const stillStands = (options: { readonly rows: GrantRows; readonly grant: TeamGrantRow; readonly at: number }) =>
  options.rows.grants().pipe(
    Effect.map(found =>
      found.some(row => row.capabilityId === options.grant.capabilityId && row.thread === options.grant.thread && row.expiresAt > options.at),
    ),
    // A storage read that fails could hide the revocation: fail closed, like every other access decision here.
    Effect.orElseSucceed(() => false),
  )

/**
 * Cuts a peer's `messages.watch` when the team grant it rides stops standing. Answers the contributions the plugin
 * registers; a stream with no team grant behind it is left untouched, so every other sharing path keeps its own rules.
 */
export const revocationWatch = (options: { readonly rows: GrantRows; readonly pollMillis?: number }) =>
  contribute(messagesWatch).around({
    name: 'team-revocation',
    band: 'policy',
    wrap: next => input =>
      Stream.unwrap(
        Effect.gen(function* () {
          const inner = next(input)
          const peer = yield* Effect.serviceOption(FederatedRequest)
          if (Option.isNone(peer)) return inner
          const capability = peer.value.capability
          if (capability === undefined) return inner
          const found = yield* options.rows.grants().pipe(Effect.orElseSucceed(() => []))
          const grant = found.find(row => row.capabilityId === capability.capability.id)
          if (grant === undefined) return inner
          const invocation = yield* CurrentInvocation

          if (invocation.participant.id !== grant.grantee) return inner
          const check = Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis
            const stands = yield* stillStands({ rows: options.rows, grant, at })
            if (!stands)
              return yield* revoked(grant.thread, `${grant.grantee} no longer holds this team’s grant: a removal, a downgrade or an expiry revoked it`)
          })
          const cut = check.pipe(Effect.repeat(Schedule.spaced(options.pollMillis ?? revocationPollMillis)))
          return inner.pipe(Stream.interruptWhen(cut))
        }),
      ),
  })
