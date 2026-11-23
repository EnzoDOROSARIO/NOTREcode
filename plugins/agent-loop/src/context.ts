import { Kernel } from '@maocode/kernel'
import { instructionsResolve } from '@maocode/instructions/contracts'
import { type Message, messagesList } from '@maocode/threads/contracts'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { Effect, Option } from 'effect'
import type { AgentContext } from './contracts.ts'
import { Conversation, type ThreadHistory } from './history.ts'
import type { ResolvedAgent } from './settings.ts'
import { toolsetFor } from './tools.ts'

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

const registered = (operationId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return Option.isSome(yield* Effect.option(kernel.operation(operationId)))
  })

/**
 * The instruction files for the thread's workspace. Both operations are optional: without a workspace or instructions
 * plugin the agent runs on its own system prompt.
 */
const instructionsFor = Effect.gen(function* () {
  const kernel = yield* Kernel
  if (!(yield* registered(workspaceRoot.id)) || !(yield* registered(instructionsResolve.id))) return []
  const root = yield* kernel.invoke(workspaceRoot, {})
  const resolved = yield* kernel.invoke(instructionsResolve, { cwd: root.root })
  return resolved.documents.map(document => ({ path: document.path, content: document.content }))
})

const systemPromptOf = (agent: ResolvedAgent, instructions: ReadonlyArray<{ readonly path: string; readonly content: string }>) =>
  [agent.systemPrompt, ...instructions.map(document => `Instructions from ${document.path}:\n\n${document.content.trim()}`)].join('\n\n---\n\n')

export interface Prompt extends AgentContext {
  readonly history: ThreadHistory
}

/** What a model call on this thread would send, built fresh from the thread each step. */
export const assemblePrompt = (input: {
  readonly threadId: string
  readonly agent: ResolvedAgent
  readonly model: string
  readonly messages?: ReadonlyArray<Message>
}) =>
  Effect.gen(function* () {
    const messages = input.messages ?? (yield* threadMessages(input.threadId))
    const instructions = yield* instructionsFor
    const toolset = yield* toolsetFor(input.agent.tools)
    const history = Conversation.of(messages, input.agent.participantId)
    const system = systemPromptOf(input.agent, instructions)
    const modelMessages = Conversation.toModelMessages(history)
    const prompt: Prompt = {
      agent: input.agent.id,
      model: input.model,
      system,
      messages: modelMessages,
      tools: toolset.specs,
      estimatedTokens: Conversation.estimateTokens({ system, messages: modelMessages, tools: toolset.specs }),
      through: history.through,
      instructions: instructions.map(document => document.path),
      history,
    }
    return { prompt, toolset }
  })
