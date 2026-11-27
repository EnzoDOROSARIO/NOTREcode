import { Kernel } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'

/**
 * One notification per drop, behind one function: the notification-center plan (`notifications.md`) replaces
 * `notifications.send` with a neutral publish contract, and when it lands only this file changes. Drop never imports the
 * inbox plugin, so an installation without it keeps working: the drop row is the record and a missing inbox is a debug
 * line, not a failure. Every other failure propagates, so a real inbox problem is never silently reported as delivered.
 *
 * The body is the sender's note (or an 80-character preview of a text drop when `preview` is on), never a secret and never
 * the payload: the recipient opens the drop in the app.
 */
export interface DropNotice {
  /** The recipient participant id. Device and peer identities reach it as `human` with their did, as their calls do. */
  readonly participant: { readonly id: string }
  readonly title: string
  readonly body: string
  readonly url: string
  readonly thread: string | null
  readonly drop: string
}

const ResolutionErrorTag = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.Literal('ResolutionError') }))

const inboxOff = (error: unknown): boolean => Option.isSome(ResolutionErrorTag(error))

export const publishDropNotice = (notice: DropNotice): Effect.Effect<void, unknown, Kernel> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel
      .invokeEncoded('notifications.send', {
        participant: { id: notice.participant.id, kind: 'human', installation: null },
        title: notice.title,
        body: notice.body,
        url: notice.url,
        ...(notice.thread === null ? {} : { thread: notice.thread }),
        source: { kind: 'drop', id: notice.drop },
      })
      .pipe(
        Effect.catch(error =>
          inboxOff(error) ? Effect.logDebug(`drop: no inbox plugin, so the notice for ${notice.drop} stayed out of the inbox`) : Effect.fail(error),
        ),
      )
  }).pipe(Effect.withSpan('drop notify', { attributes: { drop: notice.drop } }))
