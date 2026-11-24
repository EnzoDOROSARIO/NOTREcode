import { agentsGet, agentTools } from '@maocode/agent-loop/contracts'
import { type AnyOperation, CurrentInvocation, isUnaryOperation, Kernel } from '@maocode/kernel'
import { Effect, Option } from 'effect'
import { codemodeOperations } from './contracts.ts'

const own = new Set<string>(codemodeOperations.map(operation => operation.id))

/** `agent:<id>` is how agent-loop names an agent participant. */
export const agentIdOf = (participantId: string) => (participantId.startsWith('agent:') ? participantId.slice('agent:'.length) : participantId)

const offeredTo = (agentId: string, threadId: string | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    if (Option.isSome(yield* Effect.option(kernel.operation(agentTools.id)))) {
      const resolved = yield* kernel.invoke(agentTools, threadId === undefined ? { agent: agentId } : { agent: agentId, threadId }).pipe(Effect.option)
      return Option.match(resolved, { onNone: () => [], onSome: info => [...info.alwaysLoaded, ...info.loaded].map(tool => tool.operationId) })
    }
    const agent = yield* kernel.invoke(agentsGet, { id: agentId }).pipe(Effect.option)
    return Option.match(agent, { onNone: () => [], onSome: info => info.tools.filter(tool => tool.available).map(tool => tool.operationId) })
  })

export interface Allowed {
  readonly operations: ReadonlyArray<AnyOperation>
  readonly skipped: ReadonlyArray<{ readonly operationId: string; readonly reason: string }>
}

/**
 * The operations a program may call for the current caller: every loaded query and mutation except code mode's own,
 * narrowed for an agent to the tools it is offered in this thread (`agent.tools`: always-loaded plus the deferred tools
 * a search found; `agents.get` when agent-loop predates it), then to `requested` when given. Guards still decide every
 * single call; the allowlist only keeps an agent's program to the tools the agent was given.
 */
export const allowedOperations = (requested: ReadonlyArray<string> | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const invocation = yield* CurrentInvocation
    const loaded = (yield* kernel.operations).filter(operation => isUnaryOperation(operation) && !own.has(operation.id))
    let permitted = loaded
    const skipped: Array<{ operationId: string; reason: string }> = []
    if (invocation.participant.kind === 'agent' && Option.isSome(yield* Effect.option(kernel.operation(agentsGet.id)))) {
      const agentId = agentIdOf(invocation.participant.id)
      const tools = new Set(yield* offeredTo(agentId, invocation.scope.thread))
      permitted = loaded.filter(operation => tools.has(operation.id))
    }
    if (requested !== undefined) {
      const wanted = new Set(requested)
      for (const operationId of wanted)
        if (!permitted.some(operation => operation.id === operationId))
          skipped.push({ operationId, reason: 'not loaded, streaming, or not allowed for this caller' })
      permitted = permitted.filter(operation => wanted.has(operation.id))
    }
    const allowed: Allowed = { operations: permitted, skipped }
    return allowed
  })
