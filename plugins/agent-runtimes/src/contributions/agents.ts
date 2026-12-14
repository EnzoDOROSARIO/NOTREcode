import { agentsGet, agentsList } from '@notrecode/agent-loop/contracts'
import { agentExternalModels, type ExternalModelCatalog } from '@notrecode/agent-runtime-contracts/cli'
import { contribute, type Contribution } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option } from 'effect'
import type { ContributionDomain, RuntimeSources } from './sources.ts'

/**
 * This runtime's `agents.list` row: its entry, whether this machine has its CLI, and — when the caller asked
 * (`includeModels: true`) — its CLI's own model ids, read through the account plugin's seam. The read decorates the
 * row this finalize publishes, so it runs after the list exists and never on a plain list.
 */
const agentsRows = (sources: RuntimeSources): ReadonlyArray<Contribution> => [
  contribute(agentsList).finalize({
    name: sources.definition.id,
    map: (agents, input) =>
      Effect.gen(function* () {
        // `agent-loop.defaultAgent` selects this runtime's agent by id: add its entry and mark it the default where the
        // caller reads it, leaving every other entry as its own plugin described it.
        const selected = yield* sources.selectedDefaultAgent
        const listed = agents.some(agent => agent.id === sources.definition.id)
          ? agents
          : [...agents, { ...sources.info, isDefault: selected === sources.definition.id }]
        const available = yield* sources.installed
        const marked = listed.map(agent => {
          const isDefault = selected === sources.definition.id ? agent.id === sources.definition.id : agent.isDefault
          return agent.id === sources.definition.id ? { ...agent, isDefault, available } : isDefault === agent.isDefault ? agent : { ...agent, isDefault }
        })
        if (input.includeModels !== true) return marked
        const kernel = yield* Kernel
        const knows = Option.isSome(yield* Effect.option(kernel.operation(agentExternalModels.id)))
        if (!knows) return marked
        const catalog = yield* kernel
          .invoke(agentExternalModels, { agent: sources.definition.id, read: input.readModels === true })
          .pipe(Effect.orElseSucceed((): ExternalModelCatalog => ({ choices: [], state: 'unavailable', detail: 'the catalog read failed' })))

        return marked.map(row =>
          row.id === sources.definition.id ? { ...row, modelChoices: catalog.choices, modelCatalog: { state: catalog.state, detail: catalog.detail } } : row,
        )
      }),
  }),
  contribute(agentsGet).around({
    name: sources.definition.id,
    band: 'policy',
    wrap: next => input =>
      input.id === sources.definition.id
        ? Effect.map(sources.selectedDefaultAgent, selected => ({ ...sources.info, isDefault: selected === sources.definition.id }))
        : next(input),
  }),
]

export const agentsDomain: ContributionDomain = { file: 'agents.ts', order: 5, build: agentsRows }
