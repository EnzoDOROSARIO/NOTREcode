import { agentsGet, agentTools } from '@notrecode/agent-loop/contracts'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type AnyOperation } from '@notrecode/kernel/operation'
import { isUnaryOperation } from '@notrecode/kernel/operation-kind'
import { Effect, Option } from 'effect'
import { codemodeOperations } from './contracts.ts'

const own = new Set<string>(codemodeOperations.map(operation => operation.id))

/** `agent:<id>` is how agent-loop names an agent participant. */
export const agentIdOf = (participantId: string) => (participantId.startsWith('agent:') ? participantId.slice('agent:'.length) : participantId)

interface AgentTools {
  /** In the agent's model calls: always-loaded plus what a search in this thread loaded. */
  readonly offered: ReadonlyArray<string>
  /** Its deferred catalog, callable by name like a direct tool call; a program finds them with `api.tools.search`. */
  readonly catalog: ReadonlyArray<string>
}

const toolsOf = (agentId: string, threadId: string | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    if (Option.isSome(yield* Effect.option(kernel.operation(agentTools.id)))) {
      const resolved = yield* kernel
        .invoke(agentTools, threadId === undefined ? { agent: agentId, catalog: true } : { agent: agentId, threadId, catalog: true })
        .pipe(Effect.option)
      if (Option.isNone(resolved)) return { offered: [], catalog: [] } satisfies AgentTools
      const info = resolved.value
      return { offered: [...info.alwaysLoaded, ...info.loaded].map(tool => tool.operationId), catalog: info.catalog.operations ?? [] } satisfies AgentTools
    }
    const agent = yield* kernel.invoke(agentsGet, { id: agentId }).pipe(Effect.option)

    const offered = Option.match(agent, { onNone: () => [], onSome: info => info.tools.filter(tool => tool.available).map(tool => tool.operationId) })
    const tools: AgentTools = { offered, catalog: [] }
    return tools
  })

interface Allowed {
  /** What a program may call. */
  readonly operations: ReadonlyArray<AnyOperation>
  /** What `codemode.api` declares when no operation is requested: an agent's offered tools, not its whole catalog. */
  readonly declared: ReadonlyArray<AnyOperation>
  readonly skipped: ReadonlyArray<{ readonly operationId: string; readonly reason: string }>
}

/**
 * The operations a program may call for the current caller: every loaded query and mutation except code mode's own,
 * narrowed for an agent to its tools in this thread (`agent.tools`: offered and the deferred catalog; `agents.get` when
 * agent-loop predates it), then to `requested` when given. Guards still decide every single call; the allowlist only
 * keeps an agent's program to the tools the agent was given.
 */
export const allowedOperations = (requested: ReadonlyArray<string> | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const invocation = yield* CurrentInvocation
    const loaded = (yield* kernel.operations).filter(operation => isUnaryOperation(operation) && !own.has(operation.id))
    let permitted = loaded
    let declared = loaded
    const skipped: Array<{ operationId: string; reason: string }> = []
    if (invocation.participant.kind === 'agent' && Option.isSome(yield* Effect.option(kernel.operation(agentsGet.id)))) {
      const tools = yield* toolsOf(agentIdOf(invocation.participant.id), invocation.scope.thread)
      const offered = new Set(tools.offered)
      const callable = new Set([...tools.offered, ...tools.catalog])
      permitted = loaded.filter(operation => callable.has(operation.id))
      declared = loaded.filter(operation => offered.has(operation.id))
    }

    if (requested !== undefined) {
      const wanted = new Set(requested)
      for (const operationId of wanted)
        if (!permitted.some(operation => operation.id === operationId))
          skipped.push({ operationId, reason: 'not loaded, streaming, or not allowed for this caller' })
      permitted = permitted.filter(operation => wanted.has(operation.id))
      declared = permitted
    }
    const allowed: Allowed = { operations: permitted, declared, skipped }
    return allowed
  })
