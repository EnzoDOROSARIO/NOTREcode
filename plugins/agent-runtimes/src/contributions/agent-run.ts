import { agentRun } from '@notrecode/agent-loop/contracts'
import { contribute, type Contribution, Verdict } from '@notrecode/kernel/contribution'
import { runsStart } from '@notrecode/runs/contracts'
import { Effect, Option } from 'effect'
import type { ContributionDomain, RuntimeSources } from './sources.ts'

/**
 * Starting this runtime's turn, and the one thing refused before it starts: a model id of another provider, answered
 * with the call that runs it there. A run that started only to fail at once told nobody how.
 */
const agentRunContributions = (sources: RuntimeSources): ReadonlyArray<Contribution> => [
  contribute(agentRun).impl({
    name: sources.definition.id,
    strength: 'normal',
    match: { keys: [sources.definition.id] },
    run: sources.start,
  }),
  contribute(agentRun).admit({
    name: `${sources.definition.id}-model`,
    guard: input =>
      input.agent === sources.definition.id
        ? sources.modelVerdict({ threadId: input.threadId, model: input.route?.model ?? input.model })
        : Effect.succeed(Verdict.allow),
  }),
  contribute(runsStart).admit({
    name: `${sources.definition.id}-model`,
    guard: input =>
      input.kind !== sources.kind
        ? Effect.succeed(Verdict.allow)
        : Option.match(sources.decodeTurnInput(input.input), {
            onNone: () => Effect.succeed(Verdict.allow),
            onSome: turn => sources.modelVerdict({ threadId: turn.threadId, model: turn.model }),
          }),
  }),
]

export const agentRunDomain: ContributionDomain = { file: 'agent-run.ts', order: 4, build: agentRunContributions }
