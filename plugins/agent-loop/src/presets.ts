import { Kernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { AgentLoopFailure } from './contracts.ts'
import { registered } from './registry.ts'
import { agentPresetsResolve, type PresetOverlay, type PresetToolPolicy } from './seams.ts'
import type { ResolvedAgent } from './settings.ts'

const matches = (pattern: string, operationId: string) => (pattern.endsWith('.*') ? operationId.startsWith(pattern.slice(0, -1)) : pattern === operationId)

/** Whether a preset's tool policy leaves the agent this operation. */
const permits = (policy: PresetToolPolicy, operationId: string) =>
  (policy.allow === null || policy.allow.some(pattern => matches(pattern, operationId))) && !policy.deny.some(pattern => matches(pattern, operationId))

/** The agent's operation ids its preset (if any) leaves it: the tools and catalog never grow, they only lose entries. */
const filterTools = (agent: ResolvedAgent, operationIds: ReadonlyArray<string>) => {
  const preset = agent.preset
  return preset === undefined ? operationIds : operationIds.filter(operationId => permits(preset.tools, operationId))
}

/**
 * The preset a thread's next turn runs with, when a presets plugin is loaded; `undefined` without one or without a
 * preset, so such a thread builds exactly the prompt and tools it did before presets existed. `agentPreset` is the one
 * the agent names: it applies where the thread chose none.
 */
const presetFor = (threadId: string, agentPreset?: string) =>
  Effect.gen(function* () {
    if (!(yield* registered(agentPresetsResolve.id))) return undefined
    const kernel = yield* Kernel
    const resolution = yield* kernel.invoke(agentPresetsResolve, agentPreset === undefined ? { threadId } : { threadId, agentPreset })
    return resolution.preset ?? undefined
  }).pipe(
    Effect.catchTag('PresetResolveFailed', error => Effect.fail(new AgentLoopFailure({ message: error.message, hint: error.hint }))),
    Effect.withSpan('agent preset resolve', { attributes: { threadId } }),
  )

/**
 * The agent as a preset shapes it: the role prompt after the agent's own, approvals and the step cap only ever stricter,
 * the tool policy kept for `DeferredTools`. A preset cannot loosen what the agent's configuration set.
 */
const withPreset = (agent: ResolvedAgent, preset: PresetOverlay | undefined): ResolvedAgent =>
  preset === undefined
    ? agent
    : {
        ...agent,
        systemPrompt: preset.instructions.trim() === '' ? agent.systemPrompt : `${agent.systemPrompt}\n\n${preset.instructions}`,
        approvalMode: preset.approvals === 'ask' ? 'ask' : agent.approvalMode,
        maxSteps: preset.maxSteps === null ? agent.maxSteps : Math.min(agent.maxSteps, preset.maxSteps),
        preset: { id: preset.id, tools: preset.tools },
      }

/** How the agent loop reads and applies a thread's agent preset. */
export class AgentPresets {
  static readonly presetFor = presetFor
  static readonly withPreset = withPreset
  static readonly filterTools = filterTools
}
