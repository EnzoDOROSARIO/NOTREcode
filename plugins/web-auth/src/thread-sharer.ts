import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { isGuestSubject } from '@notrecode/runtime-contracts/guests'
import { Effect, Option, Schema } from 'effect'
import type { GuestLink } from './guest-links.ts'

const decodeAccess = Schema.decodeUnknownOption(Schema.Struct({ enforced: Schema.Boolean, mayShare: Schema.optionalKey(Schema.Boolean) }))
const decodeMe = Schema.decodeUnknownOption(Schema.Struct({ installationOwner: Schema.Boolean }))

const callerIsGuest = Effect.map(CurrentInvocation, invocation => isGuestSubject(invocation.participant.id))

const askInstallationOwner = Effect.gen(function* () {
  const me = decodeMe(yield* (yield* Kernel).invokeEncoded('members.me', {}))

  return Option.isSome(me) && me.value.installationOwner
})

/** Whether the caller is this installation's owner (or an agent acting for them); no answer is no. */
export const callerIsOwner = askInstallationOwner.pipe(Effect.orElseSucceed(() => false))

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
    if (yield* callerIsGuest) return false
    const kernel = yield* Kernel
    const access = decodeAccess(yield* kernel.invokeEncoded('threads.access', { thread }))
    if (Option.isNone(access)) return false
    if (access.value.enforced) return access.value.mayShare === true

    return yield* askInstallationOwner
  }).pipe(Effect.orElseSucceed(() => false))

/**
 * The invitations among these whose guests the caller may list and end: those on a thread they may share, each thread
 * asked once. The installation owner has them all, a deleted thread's too. An invitation filed under no thread is the
 * owner's alone, unless nothing of it is stored here (its guest joined another way): then there is nothing to keep back.
 */
export const callersLinks = Effect.fn('web guest links allow')(function* (links: ReadonlyArray<GuestLink>) {
  if (links.length === 0 || (yield* callerIsGuest)) return new Set<string>()
  if (yield* callerIsOwner) return new Set(links.map(link => link.prefix))
  const threads = new Set(links.flatMap(link => (link.thread === null ? [] : [link.thread])))
  const shared = new Set(yield* Effect.filter(threads, callerMayShare))

  return new Set(links.filter(link => (link.thread === null ? !link.known : shared.has(link.thread))).map(link => link.prefix))
})
