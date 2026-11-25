import { toolNameOf } from '@maocode/agent-loop'
import { type AnyOperation, contribute, CurrentInvocation, Kernel } from '@maocode/kernel'
import { type ModelRequest, modelsInvoke, type ToolSpec } from '@maocode/models/contracts'
import { Effect, Option, Stream } from 'effect'
import { agentIdOf } from './allowlist.ts'
import { codeApi, codeRun, type ToolMode } from './contracts.ts'
import { type Declarations, declarationsFor } from './declarations.ts'

const runTool = toolNameOf(codeRun.id)
const apiTool = toolNameOf(codeApi.id)

/** Marks a system prompt that already carries the API, so a fallback re-entering `models.invoke` does not add it twice. */
const marker = '# Code mode'

/** Said when the agent defers tools: the declarations are its core, `api.tools.search` finds the rest. */
const deferredNote =
  'Tools not declared here are found with `api.tools.search({ query })`; call a match as `api.<namespace>.<name>(input)` by its id (`backlog.list` → `api.backlog.list`), and read its input schema first with `api.tools.describe({ operations: [id] })`.'

export const codemodePrompt = (declarations: string, options: { readonly deferred?: boolean } = {}) =>
  [
    marker,
    '',
    `Work through \`${runTool}\`: write the body of an async TypeScript function that calls \`api.<namespace>.<name>(input)\` as declared below. One program can make many calls: loop, branch, run independent calls with \`Promise.all\`, and filter or aggregate in code so only what you need comes back. \`return\` the result (JSON); \`console.log\` output comes back too, bounded. A failed call throws \`OperationError\` (\`tag\`, \`operationId\`, \`data\` with the hint); catch it to carry on. The program runs in a sandbox: no imports, timers, files, network or processes except through \`api\`. Every call keeps your permissions; a call that needs approval pauses the program until the user answers, and calls that already completed are not repeated when it resumes.`,
    ...(options.deferred === true ? ['', deferredNote] : []),
    '',
    '```ts',
    declarations.trimEnd(),
    '```',
  ].join('\n')

/** Declarations per operation set and kernel generation: the prompt is rebuilt every step, the types rarely change. */
const makeCache = () => {
  const entries = new Map<string, Declarations>()
  return (generation: number, operations: ReadonlyArray<AnyOperation>) => {
    const key = `${generation}:${operations.map(operation => operation.id).join(',')}`
    const cached = entries.get(key)
    if (cached !== undefined) return cached
    if (entries.size >= 32) entries.clear()
    const fresh = declarationsFor(operations)
    entries.set(key, fresh)
    return fresh
  }
}

/**
 * The agent-loop integration: an `around` on `models.invoke` for agent participants that applies the agent's tool
 * mode to the request the loop built. `tools` removes `code_run`/`code_api`; `codemode` keeps only `code_run` and adds
 * the typed API of the other offered tools to the system prompt; `both` keeps every tool and adds the API. An agent
 * whose allowlist lacks `code.run` is left unchanged in every mode.
 */
export const toolModeContribution = (settings: {
  readonly toolMode: ToolMode
  readonly agents: Readonly<Record<string, ToolMode>>
  /** A thread's own tool mode (`codemode.toolMode` set with `config.set --thread`); it wins over the agent's and the default. */
  readonly threadMode?: ((thread: string) => Effect.Effect<Option.Option<ToolMode>, never, Kernel>) | undefined
}) => {
  const declarations = makeCache()
  const warned = new Set<string>()

  const rewrite = (request: ModelRequest) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      const agentId = agentIdOf(invocation.participant.id)
      const thread = invocation.scope.thread
      const threadMode = thread === undefined || settings.threadMode === undefined ? Option.none<ToolMode>() : yield* settings.threadMode(thread)
      const mode = Option.getOrElse(threadMode, () =>
        Object.hasOwn(settings.agents, agentId) ? (settings.agents[agentId] ?? settings.toolMode) : settings.toolMode,
      )
      const tools = request.tools ?? []
      const run = tools.find(tool => tool.name === runTool)
      const others = tools.filter(tool => tool.name !== runTool && tool.name !== apiTool)
      if (mode !== 'tools' && run === undefined && tools.length > 0 && !warned.has(agentId)) {
        warned.add(agentId)
        yield* Effect.logWarning(`agent ${agentId} is in ${mode} tool mode but its tools do not include code.run; add 'code.run' to the agent's tools`)
      }
      if (mode === 'tools' || run === undefined) return others.length === tools.length ? request : { ...request, tools: others }
      if (request.system?.includes(marker) === true) return request
      const kernel = yield* Kernel
      const names = new Set(others.map(tool => tool.name))
      const operations = (yield* kernel.operations).filter(operation => names.has(toolNameOf(operation.id)))
      const api = declarations((yield* kernel.generation).id, operations)
      const system = [request.system, codemodePrompt(api.text, { deferred: names.has(toolNameOf('tools.search')) })]
        .filter(part => part !== undefined && part.length > 0)
        .join('\n\n---\n\n')
      const offered: ReadonlyArray<ToolSpec> = mode === 'codemode' ? [run] : [...others, run]
      return { ...request, system, tools: offered }
    })

  return contribute(modelsInvoke).around({
    name: 'tool-mode',
    band: 'outermost',
    match: { participant: 'agent' },
    wrap: next => request => Stream.unwrap(Effect.map(rewrite(request), next)),
  })
}
