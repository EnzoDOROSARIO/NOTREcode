import type { AudienceResolver } from '@maocode/inbox'
import { Kernel, type WireError } from '@maocode/kernel'
import { NotificationAudienceUnsupported, NotificationRecipient, type RouteRequest } from '@maocode/runtime-contracts/notifications'
import { Effect, Option, Result, Schema } from 'effect'

/**
 * One composed audience resolver for the notification seams: membership decides Owner, Thread, Participant and Caller,
 * the team plugin decides Team, and each refuses what it does not own. Asking by operation id keeps this module free of
 * a plugin import, so a build that leaves the members or team built-in off pays one lookup and answers the typed
 * refusal instead of guessing.
 */

const Recipients = Schema.Array(NotificationRecipient)

/** In trust order: membership first (it decides most audiences), then the team roster. */
const resolvers: ReadonlyArray<string> = ['members.notificationAudience', 'team.notificationAudience']

const unsupported = (audience: string, message: string, hint: string) => new NotificationAudienceUnsupported({ audience, message, hint })

/** The resolver's own refusal as it crossed the encoded boundary, or the kernel reason when it never got that far. */
const refusalOf = (options: { readonly operationId: string; readonly audience: string; readonly error: WireError }): NotificationAudienceUnsupported => {
  if (options.error._tag === 'OperationFailed') {
    const declared = Option.getOrUndefined(Schema.decodeUnknownOption(NotificationAudienceUnsupported)(options.error.error))
    if (declared !== undefined) return declared
  }
  const reason = options.error._tag === 'ResolutionError' ? options.error.message : options.error._tag
  return unsupported(
    options.audience,
    `${options.operationId} could not resolve the ${options.audience} audience: ${reason}`,
    options.error.hint ?? 'Retry; if it keeps failing, run `mao doctor` for the plugin that resolves audiences.',
  )
}

/** What one resolver answered: the recipients, `undefined` when it is not loaded, or the audience it refuses. */
const ask = (
  operationId: string,
  request: RouteRequest,
): Effect.Effect<ReadonlyArray<NotificationRecipient> | undefined, NotificationAudienceUnsupported, Kernel> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const registered = yield* Effect.option(kernel.operation(operationId))
    if (Option.isNone(registered)) return undefined
    const answered = yield* Effect.result(kernel.invokeEncoded(operationId, request))
    if (Result.isFailure(answered)) return yield* Effect.fail(refusalOf({ operationId, audience: request.audience._tag, error: answered.failure }))
    const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(Recipients)(answered.success))
    if (decoded === undefined)
      return yield* Effect.fail(
        unsupported(
          request.audience._tag,
          `${operationId} answered with recipients this build cannot read`,
          'Update the plugin that resolves the audience; its answer must be the routing contract’s recipients.',
        ),
      )
    return decoded
  })

export const resolveNotificationAudience: AudienceResolver = input =>
  Effect.gen(function* () {
    const refusals: Array<string> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- trust order: the first resolver that answers wins, and a later one must not run
    for (const operationId of resolvers) {
      const answered = yield* Effect.result(ask(operationId, input.request))
      if (Result.isSuccess(answered)) {
        if (answered.success !== undefined) return answered.success
        refusals.push(`${operationId} is not loaded`)
        continue
      }
      refusals.push(answered.failure.hint)
    }
    return yield* Effect.fail(
      unsupported(
        input.request.audience._tag,
        `no loaded plugin decides the ${input.request.audience._tag} audience`,
        refusals.length === 0 ? 'Compose the members (or team) audience resolver: an audience is a selector, never a broadcast.' : refusals.join(' '),
      ),
    )
  })
