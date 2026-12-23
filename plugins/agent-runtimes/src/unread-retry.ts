import { CallerGrant, CallerOwner, CallerSession, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { processState } from '@notrecode/kernel/process-state'
import { Effect } from 'effect'

/** Who was refused, so a later try has the same rights: a guest's message is never retried as the owner's. */
const currentCaller = Effect.all({ invocation: CurrentInvocation, grant: CallerGrant, owner: CallerOwner, session: CallerSession })

interface RefusedInput {
  readonly reason: string
  /** The thread's model when the refusal is about it: while the thread keeps that model, trying again changes nothing. */
  readonly model: string | null
  readonly caller: Effect.Success<typeof currentCaller>
  /** Refusals in a row for this reason. */
  readonly refusals: number
  /** Rounds of `retryAll` to sit out before the next try. */
  readonly skip: number
}

/** Per kernel, so a plugin reload keeps what waits and two installations in one process never mix. */
const waitingByKernel = processState({
  key: '@notrecode/agent-runtimes/unread-retry#waiting',
  make: () => new WeakMap<KernelShape, Map<string, Map<string, RefusedInput>>>(),
})

/** How long refused input waits before its first new try; each refusal for the same reason doubles the wait. */
export const unreadRetryDefaultMs = 120_000

/** The longest wait, in rounds: 30 min at the default. A refused start can cost a second, and some causes never clear. */
const longestWaitRounds = 15

/**
 * The threads whose unread input no turn could be started for. No one signal covers every cause (a changed model, an
 * account signed in again, a guard's setting, a file edited by hand), so they are tried again, ever more slowly. The
 * list lives in memory: the pass at the next start finds the same input again.
 */
export class UnreadRetry {
  private static readonly waiting = Effect.fnUntraced(function* (agent: string) {
    const kernel = yield* Kernel
    const agents = waitingByKernel.get(kernel) ?? new Map<string, Map<string, RefusedInput>>()
    waitingByKernel.set(kernel, agents)
    const threads = agents.get(agent) ?? new Map<string, RefusedInput>()
    agents.set(agent, threads)

    return threads
  })

  /** Keeps a refused thread for the next try; answers whether this reason is new, so the log says each reason once. */
  static readonly keep = Effect.fnUntraced(function* (input: {
    readonly agent: string
    readonly threadId: string
    readonly reason: string
    readonly model: string | null
  }) {
    const threads = yield* UnreadRetry.waiting(input.agent)
    const before = threads.get(input.threadId)
    const isNew = before?.reason !== input.reason
    const refusals = isNew ? 1 : before.refusals + 1
    // Waiting for another model costs one setting read a round, so it never waits longer.
    const skip = input.model === null ? Math.min(2 ** (refusals - 1), longestWaitRounds) - 1 : 0
    threads.set(input.threadId, { reason: input.reason, model: input.model, caller: yield* currentCaller, refusals, skip })

    return isNew
  })

  static readonly forget = (input: { readonly agent: string; readonly threadId: string }) =>
    Effect.map(UnreadRetry.waiting(input.agent), threads => threads.delete(input.threadId))

  /** One try for each waiting thread, as the caller that was refused. A thread that still has the refused model is skipped. */
  static readonly retryAll = Effect.fnUntraced(function* <R1, R2>(input: {
    readonly agent: string
    readonly modelOf: (threadId: string) => Effect.Effect<string | undefined, unknown, R1>
    readonly resume: (threadId: string) => Effect.Effect<unknown, never, R2>
  }) {
    const threads = yield* UnreadRetry.waiting(input.agent)
    yield* Effect.forEach(
      [...threads],
      ([threadId, refused]) =>
        Effect.gen(function* () {
          if (refused.skip > 0) {
            threads.set(threadId, { ...refused, skip: refused.skip - 1 })
            return
          }
          // A setting that cannot be read now is read again at the next try.
          if (refused.model !== null && (yield* input.modelOf(threadId).pipe(Effect.orElseSucceed(() => refused.model))) === refused.model) return
          yield* input.resume(threadId)
        }).pipe(
          Effect.provideService(CurrentInvocation, refused.caller.invocation),
          Effect.provideService(CallerGrant, refused.caller.grant),
          Effect.provideService(CallerOwner, refused.caller.owner),
          Effect.provideService(CallerSession, refused.caller.session),
        ),
      { concurrency: 4, discard: true },
    )
  })
}
