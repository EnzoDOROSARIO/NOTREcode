import type { AudienceResolver } from '@notrecode/inbox'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { NotificationAudienceUnsupported, notificationsAudience } from '@notrecode/runtime-contracts/notifications'
import { Effect } from 'effect'

/** A kernel failure on the way (the seam unreachable in this build): the same typed refusal, naming what stopped it. */
const unreachable = (audience: string, reason: string) =>
  new NotificationAudienceUnsupported({
    audience,
    message: `notifications.audience could not resolve the ${audience} audience: ${reason}`,
    hint: 'Retry; if it keeps failing, run `notre doctor` for the plugin that resolves audiences.',
  })

/**
 * The notification seams' one audience resolver: `notifications.audience`, which each roster plugin wraps for the
 * audiences it decides (membership: Owner, Thread, Participant, Caller; team: Team) and the runtime refuses for the rest.
 */
export const resolveNotificationAudience: AudienceResolver = input =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* kernel
      .invoke(notificationsAudience, input.request)
      .pipe(Effect.catch(error => Effect.fail(error._tag === 'NotificationAudienceUnsupported' ? error : unreachable(input.request.audience._tag, error._tag))))
  })
