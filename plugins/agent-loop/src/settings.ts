import { Effect } from 'effect'
import { type AgentApprovalMode, type AgentLoopSettings, AgentModelMissing, AgentNotFound, type CompactionSettings, type DeferredMode } from './contracts.ts'

export const defaultAgentId = 'default'

/** The tools-core operations: what a coding agent needs and what the CLI and web call too. */
export const defaultTools = ['fs.read', 'fs.write', 'fs.edit', 'fs.applyPatch', 'fs.glob', 'fs.grep', 'shell.run', 'shell.output', 'shell.kill']

/**
 * Operations the default agent gains only when a plugin loaded them: notes it can save and search, the way to land a
 * thread workspace, language-server diagnostics and symbols, long-running processes and the thread's checkpoints. A
 * kernel without those plugins offers exactly the tools-core set. Starting and stopping a process sit behind the same
 * approval as `shell.run` in the CLI's policy.
 */
export const optionalDefaultTools = [
  'memory.note',
  'memory.search',
  'workspaces.integrate',
  'code.diagnostics',
  'code.symbols',
  'processes.start',
  'processes.list',
  'processes.logs',
  'processes.stop',
  'checkpoints.list',
  // Code mode's tool modes decide whether the model sees it; in the default `tools` mode it is removed from requests.
  'code.run',
  // Coordinator and wake-ups (`@maocode/delegation`, `@maocode/triggers`): delegate, check children, schedule your own wake.
  'agent.delegate',
  'agent.children',
  'wake.me',
] as const

/**
 * The default agent's catalog: what plugins expose and every MCP server's tools, deferred behind `tools_search` once it
 * is large. Managing MCP servers spawns processes, and `tools.list` returns every schema at once, so both stay out.
 */
export const defaultDeferredTools = ['@exposed', 'mcp.*', '!mcp.servers.*', '!tools.list']

export interface ResolvedDeferral {
  readonly mode: DeferredMode
  readonly catalog: ReadonlyArray<string>
  readonly maxTools: number
  readonly maxTokens: number
}

export interface ResolvedMemory {
  readonly enabled: boolean
  readonly maxBytes: number
}

const defaultSystemPrompt = [
  'You are a coding agent working in the user workspace through tools.',
  'Read files before you change them, keep changes minimal, and verify them when you can.',
  'When the task is done, reply with a short summary of what changed and how you checked it.',
].join(' ')

export interface ResolvedAgent {
  readonly id: string
  readonly description: string
  readonly model: string | undefined
  readonly systemPrompt: string
  readonly tools: ReadonlyArray<string>
  readonly approvalMode: AgentApprovalMode
  readonly maxSteps: number
  readonly isDefault: boolean
  /** The participant the agent acts as: messages it posts and tools it calls carry this id. */
  readonly participantId: string
  /** The agent was configured without `tools`, so the default allowlist (plus what a plugin loaded) applies. */
  readonly usesDefaultTools: boolean
  readonly deferral: ResolvedDeferral
}

export interface ResolvedCompaction {
  readonly enabled: boolean
  readonly threshold: number
  readonly keepRecentTurns: number
  readonly pruneMinChars: number
  readonly model: string | undefined
  readonly windowOf: (model: string) => number
}

export const participantIdOf = (agentId: string) => `agent:${agentId}`

/** Compaction settings with their defaults filled; a thread's own `compaction` goes through it too. */
const compactionOf = (compactionSettings: CompactionSettings = {}): ResolvedCompaction => {
  const contextWindow = compactionSettings.contextWindow ?? 200_000
  return {
    enabled: compactionSettings.enabled ?? true,
    threshold: compactionSettings.threshold ?? 0.8,
    keepRecentTurns: compactionSettings.keepRecentTurns ?? 2,
    pruneMinChars: compactionSettings.pruneMinChars ?? 2_000,
    model: compactionSettings.model,
    windowOf: model => compactionSettings.contextWindows?.[model] ?? contextWindow,
  }
}

export const resolveSettings = (settings: AgentLoopSettings) => {
  const defaultId = settings.defaultAgent ?? defaultAgentId
  const maxSteps = settings.maxSteps ?? 50
  const configured = settings.agents ?? []
  const definitions = configured.some(agent => agent.id === defaultId) ? configured : [{ id: defaultId }, ...configured]
  const agents: ReadonlyArray<ResolvedAgent> = definitions.map(definition => ({
    id: definition.id,
    description: definition.description ?? (definition.id === defaultId ? 'The default coding agent.' : definition.id),
    model: definition.model ?? settings.defaultModel,
    systemPrompt: definition.systemPrompt ?? defaultSystemPrompt,
    tools: definition.tools ?? defaultTools,
    approvalMode: definition.approvalMode ?? 'inherit',
    maxSteps: definition.maxSteps ?? maxSteps,
    isDefault: definition.id === defaultId,
    participantId: participantIdOf(definition.id),
    usesDefaultTools: definition.tools === undefined,
    deferral: {
      mode: definition.deferred ?? settings.deferred ?? 'auto',
      catalog: definition.deferredTools ?? (definition.tools === undefined ? defaultDeferredTools : []),
      maxTools: definition.deferThreshold?.tools ?? 8,
      maxTokens: definition.deferThreshold?.tokens ?? 2_000,
    },
  }))
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  const compaction = compactionOf(settings.compaction)
  const memory: ResolvedMemory = {
    enabled: settings.memory?.enabled ?? true,
    maxBytes: settings.memory?.maxBytes ?? 1_200,
  }

  const agent = (id: string | undefined) => {
    const found = byId.get(id ?? defaultId)
    if (found) return Effect.succeed(found)
    const known = agents.map(entry => entry.id)
    return Effect.fail(
      new AgentNotFound({ agent: id ?? defaultId, known, hint: `Use one of ${known.join(', ')} (agents.list), or add the agent to the agent-loop config.` }),
    )
  }

  const modelFor = (agent: ResolvedAgent, requested: string | undefined) => {
    const model = requested ?? agent.model
    if (model !== undefined) return Effect.succeed(model)
    return Effect.fail(
      new AgentModelMissing({
        agent: agent.id,
        hint: `Pass model (e.g. "anthropic/claude-sonnet-4-5"), or set a model on agent ${agent.id} or defaultModel in the agent-loop config.`,
      }),
    )
  }

  const interruptibleTools = new Set(settings.steering?.interruptibleTools ?? [])
  const steering = {
    interruptible: (operation: { readonly id: string; readonly kind: string }) => operation.kind === 'query' || interruptibleTools.has(operation.id),
  }

  return { agents, agent, modelFor, compaction, compactionOf, memory, steering }
}

export type Settings = ReturnType<typeof resolveSettings>
