import { agentsGet } from '@maocode/agent-loop/contracts'
import { type AnyOperation, CurrentInvocation, isUnaryOperation, Kernel } from '@maocode/kernel'
import { Effect, Option } from 'effect'
import { codemodeOperations } from './contracts.ts'

const own = new Set<string>(codemodeOperations.map(operation => operation.id))

/** `agent:<id>` is how agent-loop names an agent participant. */
export const agentIdOf = (participantId: string) => (participantId.startsWith('agent:') ? participantId.slice('agent:'.length) : participantId)

export interface Allowed {
  readonly operations: ReadonlyArray<AnyOperation>
  readonly skipped: ReadonlyArray<{ readonly operationId: string; readonly reason: string }>
}

/**
 * The operations a program may call for the current caller: every loaded query and mutation except code mode's own,
 * narrowed for an agent to its allowlist (`agents.get` → `tools[].available`), then to `requested` when given. Guards
 * still decide every single call; the allowlist only keeps an agent's program to the tools the agent was given.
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
      const agent = yield* kernel.invoke(agentsGet, { id: agentId }).pipe(Effect.option)
      const tools = new Set(Option.match(agent, { onNone: () => [], onSome: info => info.tools.filter(tool => tool.available).map(tool => tool.operationId) }))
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
