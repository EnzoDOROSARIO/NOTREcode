import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { isUnaryOperation } from '@notrecode/kernel/operation-kind'
import { Effect, Option } from 'effect'
import { type AgentInfo, agentsList } from '../contracts.ts'
import { toolsFor } from '../default-tools.ts'
import type { ResolvedAgent } from '../settings.ts'
import { toolNameOf } from '../tool-name.ts'
import type { ContributionDomain } from './sources.ts'

/**
 * One configured agent as `agents.list` and `agents.get` publish it: its prompt, model, approval mode and the tools it
 * may call, each marked available when the operation that serves it is loaded.
 */
export const describeAgent = Effect.fnUntraced(function* (agent: ResolvedAgent) {
  const kernel = yield* Kernel
  const tools = yield* Effect.forEach(yield* toolsFor(agent), operationId =>
    Effect.map(Effect.option(kernel.operation(operationId)), operation => ({
      operationId,
      toolName: toolNameOf(operationId),
      available: Option.isSome(operation) && isUnaryOperation(operation.value),
    })),
  )

  const info: AgentInfo = {
    id: agent.id,
    name: agent.name,
    glyph: agent.glyph,
    tone: agent.tone ?? null,
    enabled: agent.enabled,
    instructions: agent.instructions,
    reasoningEffort: agent.reasoningEffort ?? null,
    preset: agent.presetId ?? null,
    harness: agent.harness ?? null,
    description: agent.description,
    model: agent.model ?? null,
    account: agent.account ?? null,
    fallbacks: agent.fallbacks,
    systemPrompt: agent.systemPrompt,
    tools,
    approvalMode: agent.approvalMode,
    maxSteps: agent.maxSteps ?? null,
    isDefault: agent.isDefault,
  }
  return info
})

/** The loop's configured agents, as the Agents panel and the composer's `@` list read them. */
export const agentsDomain: ContributionDomain = {
  file: 'agents.ts',
  order: 9,
  build: sources =>
    Effect.succeed([
      contribute(agentsList).impl({ name: 'configured', strength: 'default', run: () => Effect.forEach(sources.settings.agents, describeAgent) }),
    ]),
}
