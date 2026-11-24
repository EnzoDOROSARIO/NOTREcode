import { Kernel } from '@maocode/kernel'
import { Effect, Option } from 'effect'
import { optionalDefaultTools, type ResolvedAgent } from './settings.ts'

/** The operations this agent may call: its allowlist, plus the optional default tools a loaded plugin registered. */
export const toolsFor = (agent: ResolvedAgent) =>
  Effect.gen(function* () {
    if (!agent.isDefault || !agent.usesDefaultTools) return agent.tools
    const kernel = yield* Kernel
    const extras = yield* Effect.filter(optionalDefaultTools, operationId => Effect.map(Effect.option(kernel.operation(operationId)), Option.isSome))
    return [...agent.tools, ...extras]
  })
