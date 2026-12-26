import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { isGuestSubject } from '@notrecode/runtime-contracts/guests'
import { Effect, Option, Schema } from 'effect'

const decodeAccess = Schema.decodeUnknownOption(Schema.Struct({ enforced: Schema.Boolean, mayShare: Schema.optionalKey(Schema.Boolean) }))
const decodeMe = Schema.decodeUnknownOption(Schema.Struct({ installationOwner: Schema.Boolean }))

/**
 * Whether the caller may share a thread, as the members plugin answers it for them: `mayShare` once an organization
 * exists, the installation owner before that (membership off means everyone may share, so the owner is the closed
 * answer). A guest never may. No answer (members off, the thread gone or unreadable) is no.
 *
 * The invites plugin asks the same before it calls, for its own messages; web-auth asks here because it owns the links
 * and the waiting browsers, and works without invites.
 */
export const callerMayShare = (thread: string) =>
  Effect.gen(function* () {
    if (isGuestSubject((yield* CurrentInvocation).participant.id)) return false
    const kernel = yield* Kernel
    const access = decodeAccess(yield* kernel.invokeEncoded('threads.access', { thread }))
    if (Option.isNone(access)) return false
    if (access.value.enforced) return access.value.mayShare === true
    const me = decodeMe(yield* kernel.invokeEncoded('members.me', {}))

    return Option.isSome(me) && me.value.installationOwner
  }).pipe(Effect.orElseSucceed(() => false))
