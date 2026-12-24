import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'
import { configResolve } from './config-resolve.ts'

/**
 * A thread that only reads: a setting of the thread beside its approval mode, never a mode of its own, because a
 * stricter mode changes the tool texts a CLI sends and so loses the context the thread shares with its parent. Every
 * edge that runs a call for an agent asks here first; it wins over full access, envelopes and remembered approvals.
 */
const key = 'approvals.onlyReads'

/** `unknown`: the thread's settings could not be read. It refuses like `held`: a lock that cannot be checked stays shut. */
export type OnlyReadsState = 'free' | 'held' | 'unknown'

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

const stateOf = (threadId: string | undefined): Effect.Effect<OnlyReadsState, never, Kernel> =>
  threadId === undefined
    ? Effect.succeed('free')
    : Effect.gen(function* () {
        const kernel = yield* Kernel
        // Without `config.resolve` (a bare kernel) no thread has settings, so none can be held.
        if (Option.isNone(yield* Effect.option(kernel.operation(configResolve.id)))) return 'free' as const
        const resolved = yield* kernel.invoke(configResolve, { key, threadId }).pipe(withInvocation(reader))
        if (resolved.value === null || resolved.value === false) return 'free' as const

        return resolved.value === true ? ('held' as const) : ('unknown' as const)
      }).pipe(
        Effect.catchCause(cause =>
          Effect.as(Effect.logWarning(`${key} of thread ${threadId} could not be read; its changes are refused`, cause), 'unknown' as const),
        ),
      )

const reasonOf = (options: { readonly state: 'held' | 'unknown'; readonly threadId: string; readonly operationId: string }) =>
  options.state === 'held'
    ? `this thread only reads, so ${options.operationId} was not run. Answer with what you found, or say what you would change; only a person can let this thread write (\`notre config set ${key} false --thread ${options.threadId}\`).`
    : `the settings of this thread could not be read, so ${options.operationId} was not run: the thread may be one that only reads. Ask the user to check \`notre config get ${key} --thread ${options.threadId}\`.`

/** Why the thread refuses this call, or `undefined` when it may run. Reads run; a call nobody can classify does not. */
const refusal = Effect.fn('only-reads check')(function* (call: {
  readonly threadId: string | undefined
  readonly operationId: string
  readonly input: unknown
  readonly apart: Apart
}) {
  const operationId = targetOf(call.apart.forwards, call.operationId, call.input)
  const kernel = yield* Kernel
  const operation = yield* Effect.option(kernel.operation(operationId))
  if (Option.isSome(operation) && operation.value.kind === 'query') return undefined
  const state = yield* stateOf(call.threadId)
  if (state === 'held' && operationId === call.apart.sandboxed) return undefined

  return state === 'free' || call.threadId === undefined ? undefined : reasonOf({ state, threadId: call.threadId, operationId })
})

/** What a wrapped CLI tells its agent about a refused call. No thread id: Codex trusts a hook by its text, once for all threads. */
const cliRefusal =
  'This thread only reads, so this call was not run. Answer with what you found, or say what you would change; only a person can let this thread write.'

const cliShellHint =
  'This thread only reads: commands run in a sandbox that refuses every write outside their temporary folder ($TMPDIR). Do not look for another way; say what you would change.'

export const OnlyReads = { key, stateOf, refusal, cliRefusal, cliShellHint } as const
