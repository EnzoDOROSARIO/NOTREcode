import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option } from 'effect'
import { optionalDefaultTools, type ResolvedAgent } from './settings.ts'

/**
 * The operations this agent may call: its allowlist, plus the optional default tools a loaded plugin registered. Every
 * agent configured without `tools` gets the extras, not only the default one, so an agent made in the directory starts
 * with `@default`'s tool set (owner round 10).
 */
export const toolsFor = (agent: ResolvedAgent) =>
  Effect.gen(function* () {
    if (!agent.usesDefaultTools) return agent.tools
    const kernel = yield* Kernel
    const extras = yield* Effect.filter(optionalDefaultTools, operationId => Effect.map(Effect.option(kernel.operation(operationId)), Option.isSome))

    return [...agent.tools, ...extras]
  })
