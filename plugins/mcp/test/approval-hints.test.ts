import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { McpProtocol, McpSchema, McpTest } from 'effect/ai'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { mcpPlugin, mcpRegistrations } from '../src/index.ts'
import { notesPlugin } from './fixtures/notes.ts'
import { connectAnswering, services } from './harness.ts'

const local = { id: 'alice', kind: 'human' as const }

/** A client that advertises no elicitation: an `Ask` comes back as the error and the next step the boundary names. */
const connect = (kernel: KernelShape) => McpTest.makeClient(mcpRegistrations({ kernel, onBehalfOf: local }), { protocols: [McpProtocol.v2025_11_25] })

const textOf = (result: McpSchema.CallToolResult) => result.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')

/** The recovery the boundary names, on its own: everything after the `next: ` line. */
const nextOf = (result: McpSchema.CallToolResult) => textOf(result).split('\nnext: ')[1] ?? ''

/** A guard that writes its reason as a sentence of its own, full stop included, as the MCP caller-writes guard does. */
const askedAdd = defineOperation({
  id: 'asked.add',
  kind: 'mutation',
  description: 'Add a thing, asking an MCP caller first.',
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
})

const askingPlugin = definePlugin({
  id: 'asked',
  version: '1.0.0',
  operations: [askedAdd],
  setup: Effect.succeed([
    contribute(askedAdd).impl({ name: 'memory', run: () => Effect.succeed({ ok: true }) }),
    contribute(askedAdd).admit({
      name: 'asks-with-a-period',
      match: { participant: 'mcp' },
      guard: () => Effect.succeed(Verdict.ask('asked.add changes state and MCP callers ask first (approval mode ask).')),
    }),
    exposeTools({ name: 'asked', entries: [{ _tag: 'Tool', operation: 'asked.add' }] }),
  ]),
})

describe('an MCP refusal names a recovery its caller has', () => {
  it.live('an Ask guard points at the client, the command and the mode — never at a parked run', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false }), notesPlugin])
        const client = yield* connect(kernel)
        const refused = yield* client.callTool({ name: 'notes.add', arguments: { text: 'from mcp' } })
        assert.isTrue(refused.isError)
        const next = nextOf(refused)
        // The boundary refuses the call before it runs, so nothing is parked, and no channel mints an approval grant:
        // the kernel's run-oriented wording is wrong here, whatever else it says.
        assert.notMatch(next, /runs\.approve/)
        assert.notMatch(next, /parked run/)
        assert.notMatch(next, /approval grant/)
        // The three paths a caller really has, each in the words of the thing to do.
        assert.match(next, /does not support elicitation/)
        // The counterpart of a tool call is `notre tool <id>`: most exposed operations have no generated `notre` command
        // of their own (`threads.create` is `notre threads new`, hand-written and unrelated to the id).
        assert.match(next, /`notre tool notes\.add`/)
        assert.notMatch(next, /parked run|approval grant/)
        assert.deepStrictEqual(JSON.parse(textOf(yield* client.callTool({ name: 'notes.list', arguments: {} }))), [])
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('invalid input points at a schema an MCP client can actually read', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false }), notesPlugin])
        const client = yield* connect(kernel)
        const invalid = yield* client.callTool({ name: 'notes.add', arguments: { title: 1 } })
        assert.isTrue(invalid.isError)
        const next = nextOf(invalid)
        // `tools.list` is an operation no MCP client is served: the boundary's own text must not send one there.
        assert.notMatch(next, /tools\.list/)
        assert.match(next, /tools\/list/)
        assert.match(next, /inputSchema/)
        assert.match(next, /`notre ops describe notes\.add` prints it/)
        assert.include(textOf(invalid), '(argument text)', 'the tool error names the failing argument')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('deferred invalid input points to tools.describe', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([mcpPlugin({ surfaces: { mcp: { mode: 'progressive', core: [] } } }), notesPlugin])
        const client = yield* connect(kernel)
        const names = (yield* client.listTools()).tools.map(tool => tool.name)
        assert.notInclude(names, 'notes.add')
        const invalid = yield* client.callTool({ name: 'tools.call', arguments: { operation: 'notes.add', input: { text: 1 } } })
        assert.isTrue(invalid.isError)
        assert.match(nextOf(invalid), /tools\.describe/)
        assert.include(nextOf(invalid), '{"operations":["notes.add"]}')
        assert.include(nextOf(invalid), 'notre ops describe notes.add')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a guard reason that ends in a full stop does not leave two of them', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false }), askingPlugin], { approvalIssuers: ['mcp'] })
        const asked: Array<McpSchema.ElicitRequestFormParams> = []
        const client = yield* connectAnswering({ kernel, onBehalfOf: local, answer: 'decline' }, asked)
        const refused = yield* client.callTool({ name: 'asked.add', arguments: {} })
        assert.isTrue(refused.isError)
        // The boundary writes the sentence, so a reason carrying its own full stop must not double it.
        assert.notInclude(textOf(refused), '.).')
        assert.match(nextOf(refused), /supports elicitation/)
        assert.lengthOf(asked, 1)
        assert.notInclude(asked[0]?.message ?? '', '..')
        assert.strictEqual(
          asked[0]?.message,
          'asked.add asks for approval: asked.add changes state and MCP callers ask first (approval mode ask). Approve this call?',
        )
      }),
    ).pipe(Effect.provide(services())),
  )
})
