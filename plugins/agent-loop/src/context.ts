import { CurrentInvocation, Kernel, withInvocation } from '@notrecode/kernel'
import { instructionsResolve } from '@notrecode/instructions/contracts'
import type { ModelMessage } from '@notrecode/models/contracts'
import { type Message, messagesList, PromptRead } from '@notrecode/threads/contracts'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect, Option } from 'effect'
import type { AgentContext } from './context-contracts.ts'
import type { AgentMode } from './contracts.ts'
import { DeferredTools } from './deferred.ts'
import { Conversation, type ThreadHistory } from './history.ts'
import { activeGoalTools } from './goal-tools.ts'
import { memoryForPrompt } from './memory.ts'
import { type FrozenPrefixes, PromptPrefix } from './prompt-prefix.ts'
import { registered } from './registry.ts'
import { mentionsBlock } from './mentions.ts'
import type { ResolvedAgent, ResolvedMemory } from './settings.ts'

/** Every message of a thread, oldest first. */
export const threadMessages = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const all: Array<Message> = []
    let cursor: number | undefined
    while (true) {
      const page = yield* kernel.invoke(messagesList, cursor === undefined ? { thread: threadId, limit: 500 } : { thread: threadId, limit: 500, cursor })
      all.push(...page.messages)
      if (page.next === null) return all
      cursor = page.next
    }
  })

/**
 * The instruction files for the thread's workspace. Both operations are optional: without a workspace or instructions
 * plugin the agent runs on its own system prompt. The root is asked for in the thread's scope: a turn assembles its
 * prompt under the run's caller (often scoped to the project only), and `agent.context` under whoever asks, yet both
 * must read the AGENTS.md the thread's tools see.
 */
const instructionsFor = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    if (!(yield* registered(workspaceRoot.id)) || !(yield* registered(instructionsResolve.id))) return []
    const invocation = yield* CurrentInvocation
    // Thread-scoped like the root, so contributions to instructions.resolve (attached references) know the thread.
    const inThread = withInvocation({ ...invocation, scope: { ...invocation.scope, thread: threadId } })
    // A plain chat has no folder (the threads plugin refuses its root): no instruction files, never the server's own.
    const root = yield* kernel.invoke(workspaceRoot, {}).pipe(inThread, Effect.option)
    if (Option.isNone(root)) return []
    const resolved = yield* kernel.invoke(instructionsResolve, { cwd: root.value.root }).pipe(inThread)
    return resolved.documents.map(document => ({ path: document.path, content: document.content }))
  })

/**
 * The agent's own prompt, led on Windows by what the machine is (the shell its commands run in, how paths look) when the
 * thread works in a folder, where those commands run. Leading, so a preset appended to the agent's prompt still ends it
 * and the block is the same bytes on every step.
 */
const agentPromptFor = (threadId: string, prompt: string) =>
  Effect.gen(function* () {
    const windows = yield* PromptPrefix.windowsHostBlock
    if (windows === undefined || !(yield* registered(workspaceRoot.id))) return prompt
    const invocation = yield* CurrentInvocation
    const root = yield* (yield* Kernel)
      .invoke(workspaceRoot, {})
      .pipe(withInvocation({ ...invocation, scope: { ...invocation.scope, thread: threadId } }), Effect.option)
    return Option.isNone(root) ? prompt : `${windows}${separator}${prompt}`
  })

/** The system prompt's pieces, in order: what `agent.context` breaks down and what the frozen prefix is made of. */
interface SystemParts {
  readonly agent: string
  readonly instructions: ReadonlyArray<string>
  readonly memory: string | undefined
  readonly mode: string | undefined
}

const separator = '\n\n---\n\n'

/**
 * The system message: the agent's own prompt, the instruction files, the bounded memory digest, then the mode block.
 * Memory sits after the rules so a note can never push them out of the prompt prefix. Nothing per-child goes here: a
 * child sends every byte of this message, so it stays the prefix a provider cache can serve (see `lineageMessage`).
 */
const systemPromptOf = (parts: SystemParts) =>
  [parts.agent, ...parts.instructions, ...(parts.memory === undefined ? [] : [parts.memory]), ...(parts.mode === undefined ? [] : [parts.mode])].join(separator)

export interface Prompt extends AgentContext {
  readonly history: ThreadHistory
  readonly systemParts: SystemParts
  /** Why the thread exists: the block naming its ancestors, sent after the cached prefix. */
  readonly lineage: string | undefined
  /** How many ancestors `lineage` names: 0 for a root or without the threads plugin. */
  readonly ancestors: number
}

/** Seq of the agent's latest compaction marker: the frozen prefix is read again after each compaction. */
const compactionEpoch = (messages: ReadonlyArray<Message>, participantId: string) =>
  messages.reduce(
    (latest, message) =>
      message.author.kind === 'agent' && message.author.id === participantId && Conversation.markerOf(message) !== undefined
        ? Math.max(latest, message.seq)
        : latest,
    0,
  )

/**
 * The prompt messages with the newest user message's \`@\` mentions resolved under it (\`mentions.ts\`): the token stays
 * where the person typed it and what it points at rides with the message, so the frozen prefix above is untouched.
 */
const withMentions = (input: { readonly messages: ReadonlyArray<ModelMessage>; readonly threadId: string }) =>
  Effect.gen(function* () {
    const last = input.messages.findLastIndex(message => message.role === 'user')
    const target = input.messages[last]
    if (target === undefined || target.role !== 'user') return input.messages
    const block = yield* mentionsBlock({ threadId: input.threadId, text: target.content })
    if (block === '') return input.messages
    return input.messages.map((message, at): ModelMessage =>
      at === last && message.role === 'user' ? { ...message, content: `${message.content}\n\n${block}` } : message,
    )
  })

/** What a model call on this thread would send, built fresh from the thread each step around the frozen prefix. */
export const assemblePrompt = (input: {
  readonly threadId: string
  readonly agent: ResolvedAgent
  readonly model: string
  readonly messages?: ReadonlyArray<Message>
  readonly memory: ResolvedMemory
  /** The thread's project; `undefined` lets `memory.digest` default it from the invocation scope. */
  readonly project?: string | undefined
  /** The preset id an `own`-memory turn reads its `role:<id>` notes for; absent for a shared preset. */
  readonly role?: string | undefined
  /** Default `build`. `plan` offers queries only and adds the plan-mode block. */
  readonly mode?: AgentMode
  /** Operation ids the model's edit format leaves out. */
  readonly dropTools?: ReadonlyArray<string>
  /** Reuses the thread's memory digest across steps; omitted reads it each time. */
  readonly frozen?: FrozenPrefixes | undefined
  /** Within a model step, share the live digest with the injection collector. */
  readonly readMemory?: ReturnType<typeof memoryForPrompt>
  /**
   * The history goes into a model's prompt (a turn), not to whoever asked (`agent.context`): read as `PromptRead`, so the
   * model gets the thread as stored even when the person who started the turn reads its calls redacted (multiplayer D24).
   */
  readonly forModel?: boolean
}) =>
  Effect.gen(function* () {
    const messages = input.messages ?? (yield* threadMessages(input.threadId).pipe(Effect.provideService(PromptRead, input.forModel === true)))
    const instructions = yield* instructionsFor(input.threadId)
    const readMemory =
      input.readMemory ?? memoryForPrompt({ threadId: input.threadId, project: input.project, role: input.role, maxBytes: input.memory.maxBytes })
    const memory = !input.memory.enabled
      ? undefined
      : input.frozen === undefined
        ? yield* readMemory
        : yield* input.frozen.memory({
            threadId: input.threadId,
            agentId: input.agent.id,
            role: input.role,
            epoch: compactionEpoch(messages, input.agent.participantId),
            read: readMemory,
          })
    const mode = input.mode ?? 'build'
    const dropped = new Set(input.dropTools ?? [])
    const { toolset } = yield* DeferredTools.resolve(
      input.agent,
      messages,
      operation => !dropped.has(operation.id) && (mode === 'build' || operation.kind === 'query'),
      yield* activeGoalTools(input.threadId),
    )
    const history = Conversation.of(messages, input.agent.participantId)
    const lineage = yield* PromptPrefix.lineage(input.threadId)
    const systemParts: SystemParts = {
      agent: yield* agentPromptFor(input.threadId, input.agent.systemPrompt),
      instructions: instructions.map(document => `Instructions from ${document.path}:\n\n${document.content.trim()}`),
      memory: memory?.text,
      mode: PromptPrefix.modeBlock(mode),
    }
    const system = systemPromptOf(systemParts)
    const modelMessages = yield* withMentions({ messages: Conversation.toModelMessages(history), threadId: input.threadId })
    const lineageMessage = PromptPrefix.threadsBlock(lineage)
    // The lineage rides as its own user turn, so a child sends the agent prompt and tool schemas byte-identical to its
    // coordinator and pays only these lines uncached. It sits above the thread's first user turn and never moves: a new
    // user message appends below it, so the prefix a provider cached stays identical from one turn to the next.
    const promptMessages: ReadonlyArray<ModelMessage> =
      lineageMessage === undefined
        ? modelMessages
        : (() => {
            const first = modelMessages.findIndex(message => message.role === 'user')
            const lineageTurn: ModelMessage = { role: 'user', content: lineageMessage }
            return first === -1 ? [lineageTurn, ...modelMessages] : [...modelMessages.slice(0, first), lineageTurn, ...modelMessages.slice(first)]
          })()
    const prompt: Prompt = {
      agent: input.agent.id,
      model: input.model,
      system,
      messages: promptMessages,
      tools: toolset.specs,
      estimatedTokens: Conversation.estimateTokens({ system, messages: promptMessages, tools: toolset.specs }),
      through: history.through,
      instructions: instructions.map(document => document.path),
      memory: memory === undefined ? null : { notes: memory.notes, bytes: memory.bytes, truncated: memory.truncated },
      mode,
      history,
      systemParts,
      lineage: lineageMessage,
      ancestors: lineage.length,
    }
    return { prompt, toolset, messages }
  })
