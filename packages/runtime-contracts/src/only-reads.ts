import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { OperationDef } from '@notrecode/kernel/operation'
import { Effect, Option, Schema } from 'effect'
import { configResolve } from './config-resolve.ts'

/**
 * A thread that only reads: a setting of the thread beside its approval mode, never a mode of its own, because a
 * stricter mode changes the tool texts a CLI sends and so loses the context the thread shares with its parent. Every
 * edge that runs a call for an agent asks here first; it wins over full access, envelopes and remembered approvals. It holds
 * for the threads started from it too, on every level.
 */
const key = 'approvals.onlyReads'

/** `unknown`: the thread's settings could not be read. It refuses like `held`: a lock that cannot be checked stays shut. */
type OnlyReadsState = 'free' | 'held' | 'unknown'

/** The read of the threads one was made from, nearest first; not `complete` when the way up breaks off. `kind` says how the thread below each of them came from it. */
type AncestryRead = OperationDef<
  { readonly threadId: string },
  {
    readonly ancestors: ReadonlyArray<{ readonly threadId: string; readonly project: string | null; readonly kind: string }>
    readonly complete: boolean
  },
  { readonly _tag: string },
  'query'
>

/** Whether a thread only reads, and the thread that decides it: itself, or one it was started from. */
interface Hold {
  readonly state: OnlyReadsState
  readonly by: string
  /** `unknown` because the way up breaks off at a thread nothing is known of, not because a setting is damaged. */
  readonly cut?: true
}

/** The operations the rule treats apart, named by the caller. One that is left out is refused like any other change. */
interface Apart {
  /** Runs a command: its own plugin keeps a held thread's command from writing, or refuses it. */
  readonly sandboxed: string
  /** Runs the operation its input names, so the rule is about that one. */
  readonly forwards: string
}

const TargetCall = Schema.Struct({ operation: Schema.String, input: Schema.optionalKey(Schema.Json) })
const decodeTarget = Schema.decodeUnknownOption(TargetCall)

// The input is whatever the agent sent; Schema parses it here, before any handler has.
// oxlint-disable-next-line antislop/no-unknown-parameters
const targetOf = (forwards: string, operationId: string, input: unknown): string =>
  operationId === forwards
    ? Option.match(decodeTarget(input), { onNone: () => operationId, onSome: call => targetOf(forwards, call.operation, call.input) })
    : operationId

/** Read as the process, not as the caller: a guest who may not read settings must not find the lock unreadable. */
const reader = { participant: { id: 'only-reads', kind: 'service' as const }, scope: {}, correlationId: 'only-reads' }

/** What the thread's own setting says. `let-write`: a person said so in this thread, not merely nobody said otherwise. */
const ownState = (threadId: string): Effect.Effect<OnlyReadsState | 'let-write', never, Kernel> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    // Without `config.resolve` (a bare kernel) no thread has settings, so none can be held.
    if (Option.isNone(yield* Effect.option(kernel.operation(configResolve.id)))) return 'free' as const
    const resolved = yield* kernel.invoke(configResolve, { key, threadId }).pipe(withInvocation(reader))
    if (resolved.value === false && resolved.source === 'thread') return 'let-write' as const
    if (resolved.value === null || resolved.value === false) return 'free' as const

    return resolved.value === true ? ('held' as const) : ('unknown' as const)
  }).pipe(
    Effect.catchCause(cause =>
      Effect.as(Effect.logWarning(`${key} of thread ${threadId} could not be read; its changes are refused`, cause), 'unknown' as const),
    ),
  )

/** A copy goes its own way, so a person can let it write while the thread it was copied from only reads. */
const copies = new Set(['fork', 'import'])

/**
 * Whether a thread only reads: its own setting, else that of any thread above it, read at each call. Nothing is copied
 * down, so a thread below gets back what it had itself once the one above may write again.
 */
const holdOf = (threadId: string, above: AncestryRead): Effect.Effect<Hold, never, Kernel> =>
  Effect.gen(function* () {
    let own = yield* ownState(threadId)
    if (own === 'held' || own === 'unknown') return { state: own, by: threadId }
    const kernel = yield* Kernel
    const { ancestors, complete } = yield* kernel.invoke(above, { threadId }).pipe(
      withInvocation(reader),
      // A thread nobody recorded has no parents, and neither has any without the threads plugin.
      Effect.catchIf(
        error => error._tag === 'ThreadNotFound' || error._tag === 'ResolutionError',
        () => Effect.succeed({ ancestors: [], complete: true }),
      ),
    )
    for (const parent of ancestors) {
      if (own === 'let-write' && copies.has(parent.kind)) return { state: 'free' as const, by: threadId }
      own = yield* ownState(parent.threadId)
      if (own === 'held' || own === 'unknown') return { state: own, by: parent.threadId }
    }
    // Nobody can say what the threads past the break say, so the stricter answer holds.
    if (!complete) return { state: 'unknown' as const, by: ancestors.at(-1)?.threadId ?? threadId, cut: true as const }

    return { state: 'free' as const, by: threadId }
  }).pipe(
    Effect.catchCause(cause =>
      Effect.as(Effect.logWarning(`the threads above ${threadId} could not be read; its changes are refused`, cause), {
        state: 'unknown' as const,
        by: threadId,
      }),
    ),
  )

const stateOf = (threadId: string | undefined, above: AncestryRead): Effect.Effect<OnlyReadsState, never, Kernel> =>
  threadId === undefined ? Effect.succeed('free') : Effect.map(holdOf(threadId, above), hold => hold.state)

const reasonOf = (options: { readonly hold: Hold; readonly threadId: string; readonly operationId: string }) => {
  const { by, state } = options.hold
  const inherited = by !== options.threadId
  if (state === 'held')
    return `this thread only reads${inherited ? `, because thread ${by} above it does` : ''}, so ${options.operationId} was not run. Answer with what you found, or say what you would change; only a person can let this thread write (\`notre config set ${key} false --thread ${by}\`).`

  if (options.hold.cut === true)
    return `nothing is known any more of thread ${by} above this one, so ${options.operationId} was not run: that thread may be one that only reads. Ask the user to put this thread below another one (\`notre ops run threads.link '{"threadId":"${options.threadId}","parentId":"<thread>","kind":"subagent"}'\`).`

  return `the settings of ${inherited ? `thread ${by}, above this one,` : 'this thread'} could not be read, so ${options.operationId} was not run: the thread may be one that only reads. Ask the user to check \`notre config get ${key} --thread ${by}\`.`
}

/** Why the thread refuses this call, or `undefined` when it may run. Reads run; a call nobody can classify does not. */
const refusal = Effect.fn('only-reads check')(function* (call: {
  readonly threadId: string | undefined
  readonly operationId: string
  readonly input: unknown
  readonly apart: Apart
  readonly above: AncestryRead
}) {
  const operationId = targetOf(call.apart.forwards, call.operationId, call.input)
  const kernel = yield* Kernel
  const operation = yield* Effect.option(kernel.operation(operationId))
  if (Option.isSome(operation) && operation.value.kind === 'query') return undefined
  if (call.threadId === undefined) return undefined
  const hold = yield* holdOf(call.threadId, call.above)
  if (hold.state === 'free' || (hold.state === 'held' && operationId === call.apart.sandboxed)) return undefined

  return reasonOf({ hold, threadId: call.threadId, operationId })
})

/** What a wrapped CLI tells its agent about a refused call. No thread id: Codex trusts a hook by its text, once for all threads. */
const cliRefusal =
  'This thread only reads, so this call was not run. Answer with what you found, or say what you would change; only a person can let this thread write.'

const cliShellHint =
  'This thread only reads: commands run in a sandbox that refuses every write outside their temporary folder ($TMPDIR). Do not look for another way; say what you would change.'

export const OnlyReads = { key, holdOf, stateOf, refusal, cliRefusal, cliShellHint } as const
