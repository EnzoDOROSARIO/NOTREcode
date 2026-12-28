import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@notrecode/config'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent } from '@notrecode/kernel-test/invocation'
import { mcpServersAdd } from '@notrecode/mcp/contracts/servers'
import { toolsSearch } from '@notrecode/mcp/contracts/search'
import { threadsCreate } from '@notrecode/threads/contracts'
import { ConfigProvider, Effect, Layer } from 'effect'
import { scratch } from '@notrecode/cli-testing/scratch'
import { cliRuntimeLayer } from '../src/profile.ts'

/**
 * Rule 7 of the review: an agent sets `mcp.exposeReadToolsFrom` with `config.set`. The call is a normal question for an agent
 * (`config.set` asks `changes a setting`), and in the owner's full-access thread the same call passes and the server's read
 * tool is found by a new agent's search. The fixture is a real stdio process; the home and the port are the scratch ones.
 */
const fixtureServer = new URL('../../../plugins/mcp/test/fixtures/fake-mcp-server.ts', import.meta.url).pathname

const agentIn = (thread: string, project: string, id = 'notes-agent') =>
  agent(`agent:${id}`, { scope: { project, thread }, correlationId: `test:${thread}:${id}` })

describe('an agent sets which servers expose their read tools', () => {
  it.live(
    'an agent asks for mcp.exposeReadToolsFrom; in the full-access thread it sets it, and a new agent finds the read tool by search',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const runtime = Layer.unwrap(cliRuntimeLayer({ project: dirs.project, capabilities: ['config'], plugins: [], scripted: undefined })).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: dirs.home } })))),
        )
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(mcpServersAdd, { server: { name: 'fake', transport: { _tag: 'Stdio', command: 'node', args: [fixtureServer] } } })
          const own = yield* kernel.invoke(threadsCreate, { title: 'owner' })
          const other = yield* kernel.invoke(threadsCreate, { title: 'other' })
          const project = own.project ?? dirs.project

          // The agent's call is a question, and nothing is set before the yes.
          const asked = yield* Effect.flip(
            kernel.invoke(configSet, { key: 'mcp.exposeReadToolsFrom', value: ['fake'] }).pipe(withInvocation(agentIn(own.id, project))),
          )
          assert.strictEqual(asked._tag, 'ApprovalRequired', JSON.stringify(asked))
          const before = yield* kernel.invoke(toolsSearch, { query: 'fake echo' }).pipe(withInvocation(agentIn(other.id, project, 'search-agent')))
          assert.notInclude(
            before.tools.map(tool => tool.operation),
            'mcp.fake.echo',
          )

          // The owner's full-access thread: the same agent call passes, and a new agent finds the read tool.
          yield* kernel.invoke(configSet, { key: 'approvals.mode', value: 'full-access', scope: 'thread', thread: own.id })
          const set = yield* kernel.invoke(configSet, { key: 'mcp.exposeReadToolsFrom', value: ['fake'] }).pipe(withInvocation(agentIn(own.id, project)))
          assert.deepInclude(set.effective, { value: ['fake'] })
          const matches = yield* kernel.invoke(toolsSearch, { query: 'fake echo' }).pipe(withInvocation(agentIn(other.id, project, 'search-agent')))
          assert.include(
            matches.tools.map(tool => tool.operation),
            'mcp.fake.echo',
          )
        }).pipe(Effect.provide(runtime))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
