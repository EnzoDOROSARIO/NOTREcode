import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { toolsSearch } from '../src/contracts/search.ts'
import { mcpServersAdd } from '../src/contracts/servers.ts'
import { toolsCall } from '../src/contracts/tools.ts'
import { mcpPlugin } from '../src/index.ts'
import { fixtureServer, services } from './harness.ts'

/**
 * An agent of the owner adds an MCP server through its own connection, in the owner's full-access turn, and a NEW agent
 * connection then finds the server's read tool by search and calls it. The fixture is a real stdio process, started and
 * stopped with the scope; the home and the port are the test's own, never the live installation.
 */

const local: Participant = { id: 'local', kind: 'human' }

const approvalsGetMode = defineOperation({
  id: 'approvals.getMode',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ mode: Schema.String, source: Schema.String }),
})

const fullAccess: Plugin = definePlugin({
  id: 'stand-in-mode',
  version: '1.0.0',
  operations: [approvalsGetMode],
  setup: Effect.succeed([contribute(approvalsGetMode).impl({ name: 'fixed', run: () => Effect.succeed({ mode: 'full-access', source: 'test' }) })]),
})

/** The person a turn runs for, as `agent.turn.person` answers it: the owner, and only the owner wrote what the turn reads. */
const turnPersonOperation = defineOperation({
  id: 'agent.turn.person',
  kind: 'query',
  input: Schema.Struct({ threadId: Schema.String }),
  output: Schema.Struct({ _tag: Schema.String, person: Schema.Struct({ id: Schema.String, kind: Schema.String }), onlyPerson: Schema.Boolean }),
})

const turnOwner: Plugin = definePlugin({
  id: 'stand-in-turn',
  version: '1.0.0',
  operations: [turnPersonOperation],
  setup: Effect.succeed([
    contribute(turnPersonOperation).impl({ name: 'fixed', run: () => Effect.succeed({ _tag: 'Person' as const, person: local, onlyPerson: true }) }),
  ]),
})

/** The thread's creator, as `threads.get` answers it. */
const threadsGet = defineOperation({
  id: 'threads.get',
  kind: 'query',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({ createdBy: Schema.Struct({ id: Schema.String }) }),
})

const creator: Plugin = definePlugin({
  id: 'stand-in-threads',
  version: '1.0.0',
  operations: [threadsGet],
  setup: Effect.succeed([contribute(threadsGet).impl({ name: 'fixed', run: () => Effect.succeed({ createdBy: { id: 'bob' } }) })]),
})

const agentOf = (id: string, thread: string) => ({
  participant: { id, kind: 'agent' as const, onBehalfOf: local },
  scope: { thread },
  correlationId: `corr-${id}`,
})

const fake = {
  name: 'fake',
  transport: { _tag: 'Stdio' as const, command: 'node', args: [fixtureServer] },
}

// The fixture is a Node process loading Effect: the first connection takes longer than the 2 s default.
const spawnTimeout = 10_000

describe('an agent adds an MCP server and a new agent uses its read tool', () => {
  it.live(
    'the owner\u2019s agent adds the server; a second agent finds mcp.fake.echo by search and calls it',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* makeKernel([mcpPlugin({ connectTimeout: '5 seconds', exposeReadToolsFrom: ['fake'] }), fullAccess, turnOwner, creator])
          const adder = agentOf('notes-agent', 'T1')
          const status = yield* withInvocation(adder)(kernel.invoke(mcpServersAdd, { server: fake }))
          assert.strictEqual(status.state, 'connected')

          const newcomer = agentOf('search-agent', 'T2')
          const matches = yield* withInvocation(newcomer)(kernel.invoke(toolsSearch, { query: 'fake echo' }))
          assert.include(
            matches.tools.map(tool => tool.operation),
            'mcp.fake.echo',
          )
          const result = yield* withInvocation(newcomer)(kernel.invoke(toolsCall, { operation: 'mcp.fake.echo', input: { text: 'by a new agent' } }))
          assert.include(JSON.stringify(result), 'echo: by a new agent')
        }),
      ).pipe(Effect.provide(services())),
    spawnTimeout,
  )
})
