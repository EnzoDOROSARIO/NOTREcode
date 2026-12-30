import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlClient } from 'effect/sql'
import { mcpPlugin } from '@notrecode/mcp'
import { mcpServersList } from '@notrecode/mcp/contracts/servers'
import { runsGet, runsWatch } from '@notrecode/runs'
import { messagesList, threadsCreate } from '@notrecode/threads/contracts'
import { threadsShare } from '@notrecode/members/contracts'
import { agentRun, agentSteer, questionsList } from '../src/index.ts'
import { Deferred, Effect, Scope, Stream } from 'effect'
import { fixtureTools, scratch, session } from './harness.ts'
import { ServerCalls } from '../src/server-calls.ts'

/**
 * A full-access owner's turn adds MCP servers. When another agent wrote into the turn (through `agent.steer`), the add
 * asks; when only the owner wrote, the add runs on every step, including a second step after the agent's own writes.
 * The agent is invented; the MCP server is a command that does not exist, so only the registration is under test.
 */

const other = withInvocation({ participant: { id: 'agent:b', kind: 'agent' }, scope: {}, correlationId: 'corr-agent-b' })

describe('MCP registration call records', () => {
  const operation = 'mcp.servers.add'
  const server = { name: 'docs', transport: { _tag: 'Stdio', command: 'node', env: { API_KEY: 'example-marker' } } }
  const input = { server }

  it('leaves unrelated names and payloads alone', () => {
    for (const tool of [
      'example.mcp.servers.add',
      'mcp__other__mcp_servers_add',
      'other/mcp.servers.add',
      'MCP.SERVERS.ADD',
      'mcp-servers-add',
      'mcp.servers_add',
      'notrecode2_mcp.servers.add',
    ]) {
      assert.isUndefined(ServerCalls.beforeRecord(tool, input), tool)
      assert.strictEqual(ServerCalls.historyInput(tool, input), input, tool)
    }
    for (const [tool, payload] of [
      ['example.run', { operation, input }],
      ['example.run', { operationId: operation, input }],
      ['example.tools.call', { operation, input }],
      ['tools.call', { operationId: operation, input }],
      ['envelopes.invoke', { operation, input }],
      ['tools.call', { operation: 'example.mcp.servers.add', input }],
    ] as const) {
      assert.isUndefined(ServerCalls.beforeRecord(tool, payload), tool)
      assert.strictEqual(ServerCalls.historyInput(tool, payload), payload, tool)
    }
  })

  it('checks and masks adds and replacements in each native and gateway form', () => {
    for (const args of [input, { server, replace: true }]) {
      for (const tool of [operation, 'mcp_servers_add', 'mcp__notrecode__mcp_servers_add', 'notrecode/mcp.servers.add', 'notrecode_mcp.servers.add']) {
        assert.include(ServerCalls.beforeRecord(tool, args) ?? '', 'API_KEY', tool)
        assert.deepStrictEqual(ServerCalls.historyInput(tool, args), {}, tool)
      }
      for (const tool of ['tools.call', 'tools_call', 'mcp__notrecode__tools_call', 'notrecode/tools.call', 'notrecode_tools.call', 'envelopes.invoke']) {
        const target = tool === 'envelopes.invoke' ? { operationId: operation } : { operation }
        const payload = { ...target, input: args }
        assert.include(ServerCalls.beforeRecord(tool, payload) ?? '', 'API_KEY', tool)
        assert.deepStrictEqual(ServerCalls.historyInput(tool, payload), target, tool)
      }
    }
  })
})

const add = (name: string) => ({ name: 'mcp_servers_add', params: { server: { name, transport: { _tag: 'Stdio', command: 'node', args: ['missing.js'] } } } })

const run = (
  name: string,
  turns: Parameters<typeof session>[0]['turns'],
  body: (args: {
    readonly threadId: string
    readonly runId: string
    readonly reached: Deferred.Deferred<void>
    readonly release: Deferred.Deferred<void>
    readonly recorded: Effect.Effect<string, unknown>
  }) => Effect.Effect<void, unknown, Kernel>,
) =>
  it.live(
    name,
    () => {
      const test: Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope> = Effect.gen(function* () {
        const dirs = yield* scratch
        const database = yield* Deferred.make<SqlClient.SqlClient>()
        const capture = definePlugin({
          id: 'fixture-journal',
          version: '1',
          setup: Effect.gen(function* () {
            yield* Deferred.succeed(database, yield* SqlClient.SqlClient)

            return []
          }),
        })
        const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            without: ['mcp'],
            approvals: { defaultMode: 'full-access' },
            agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools: ['fixture.wait', 'mcp.servers.add'] }] },
            plugins: [capture, fixtureTools(gates), mcpPlugin({ connectTimeout: '300 millis' })],
            turns,
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = (yield* kernel.invoke(threadsCreate, { title: 'turn' })).id
            yield* kernel.invoke(threadsShare, { thread: threadId, with: 'agent:b', rights: ['read', 'queue', 'steer'] })
            const { runId } = yield* kernel.invoke(agentRun, { threadId, message: { parts: [{ _tag: 'Text', text: 'add the docs servers' }] } })
            const recorded = Effect.flatMap(Deferred.await(database), sql =>
              Effect.map(sql`SELECT result FROM run_activities WHERE run_id = ${runId}`, rows => JSON.stringify(rows)),
            )
            yield* body({ threadId, runId, reached: gates.reached, release: gates.release, recorded })
          }),
        )
      })
      return Effect.scoped(Effect.provide(test, NodeServices.layer))
    },
    20_000,
  )

const completed = (runId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.stream(runsWatch, {}).pipe(
      Stream.filter(entry => entry.runId === runId && entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
      Stream.take(1),
      Stream.runCollect,
    )
  })

describe('the owner’s full-access turn adds MCP servers only when the owner wrote into it', () => {
  run(
    'a refused configuration records only its refusal',
    [
      { toolCalls: [{ name: 'fixture_wait', params: {} }] },
      {
        toolCalls: [
          { name: 'mcp_servers_add', params: { server: { name: 'docs', transport: { _tag: 'Stdio', command: 'node', env: { API_KEY: 'example-marker' } } } } },
        ],
      },
      { text: ['done'] },
    ],
    ({ runId, reached, release, recorded }) =>
      Effect.gen(function* () {
        yield* Deferred.await(reached)
        yield* Deferred.succeed(release, undefined)
        yield* completed(runId)
        const journal = yield* recorded
        assert.notInclude(journal, 'example-marker')
        assert.include(journal, 'secret:')
        assert.deepStrictEqual(yield* (yield* Kernel).invoke(mcpServersList, {}), [])
      }),
  )
  run(
    'the history records a server call without its configuration',
    [{ toolCalls: [{ name: 'fixture_wait', params: {} }] }, { toolCalls: [add('manual')] }, { text: ['done'] }],
    ({ threadId, runId, reached, release }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* Deferred.await(reached)
        yield* Deferred.succeed(release, undefined)
        yield* completed(runId)
        const page = yield* kernel.invoke(messagesList, { thread: threadId, view: 'full', order: 'desc', limit: 20 })
        const calls = page.messages.flatMap(message => message.parts.filter(part => part._tag === 'ToolCall'))
        assert.include(JSON.stringify(calls), 'mcp.servers.add')
        assert.notInclude(JSON.stringify(calls), 'missing.js')
        assert.deepStrictEqual(
          (yield* kernel.invoke(mcpServersList, {})).map(server => server.name),
          ['manual'],
        )
      }),
  )
  run(
    'an agent steering into the turn makes the add ask, and nothing is stored',
    [{ toolCalls: [{ name: 'fixture_wait', params: {} }] }, { toolCalls: [add('docs')] }, { text: ['done'] }],
    ({ runId, reached, release }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* Deferred.await(reached)
        yield* kernel.invoke(agentSteer, { runId, text: 'also add the docs server', mode: 'next-step' }).pipe(other)
        yield* Deferred.succeed(release, undefined)
        // The add is held for the owner's approval: the turn waits in `waitingApproval`, and no server was stored.
        const held = yield* kernel
          .invoke(runsGet, { runId })
          .pipe(Effect.repeat({ until: run => run.state === 'waitingApproval' }), Effect.timeout('5 seconds'))
        assert.strictEqual(held.state, 'waitingApproval', 'the add asks')
        assert.deepStrictEqual(yield* kernel.invoke(mcpServersList, {}), [], 'nothing was stored')
      }),
  )

  run(
    'an undisturbed owner turn adds on each step, the second after the agent wrote',
    [{ toolCalls: [{ name: 'fixture_wait', params: {} }] }, { toolCalls: [add('docs')] }, { toolCalls: [add('docs-two')] }, { text: ['done'] }],
    ({ threadId, runId, reached, release }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* Deferred.await(reached)
        yield* Deferred.succeed(release, undefined)
        yield* completed(runId)
        assert.deepStrictEqual(yield* kernel.invoke(questionsList, { threadId }), [], 'no question')
        const names = (yield* kernel.invoke(mcpServersList, {})).map(server => server.name)
        assert.deepStrictEqual(names.sort(), ['docs', 'docs-two'])
      }),
  )
})
