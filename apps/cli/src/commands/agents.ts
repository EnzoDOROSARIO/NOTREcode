import { agentsGet, agentsList } from '@maocode/agent-loop/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** The agents come from the agent-loop settings, so the capability is on; nothing here calls a model. */
const core = { capabilities: ['agent-loop'] } as const

const list = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const agents = yield* kernel.invoke(agentsList, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          agents,
          agents.length === 0
            ? out.line('no agents configured; the default agent is always available.')
            : Effect.forEach(
                agents,
                agent => {
                  const available = agent.tools.filter(tool => tool.available).length
                  const isDefault = agent.isDefault ? '\t(default)' : ''
                  return out.line(
                    `${agent.id}\t${agent.model ?? '(no model)'}\t${agent.approvalMode}\t${available}/${agent.tools.length} tools\t${agent.description}${isDefault}`,
                  )
                },
                { discard: true },
              ),
        )
      }),
    core,
  )

const show = (id: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const agent = yield* kernel.invoke(agentsGet, { id }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          agent,
          Effect.gen(function* () {
            yield* out.line(`${agent.id}\t${agent.description}${agent.isDefault ? '\t(default)' : ''}`)
            yield* out.line(`model     ${agent.model ?? '(no model)'}`)
            yield* out.line(`approvals ${agent.approvalMode} · max ${agent.maxSteps} steps`)
            yield* out.line(`system    ${agent.systemPrompt}`)
            for (const tool of agent.tools) yield* out.line(`tool      ${tool.operationId} (${tool.toolName})${tool.available ? '' : ' — not loaded'}`)
          }),
        )
      }),
    core,
  )

/** The agent commands, grouped so the module has one export. */
export const agents = { list, show }
