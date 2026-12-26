import { assert, describe, it } from '@effect/vitest'
import { type Decision, DecisionLog } from '@notrecode/kernel/explain'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect } from 'effect'
import type { McpSchema } from 'effect/ai'
import { mcpPlugin } from '../src/index.ts'
import { notesPlugin } from './fixtures/notes.ts'
import { connectAnswering, services } from './harness.ts'

const local = { id: 'alice', kind: 'human' as const }

const textOf = (result: McpSchema.CallToolResult) => result.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')

describe('an MCP call that needs a person', () => {
  it.live('is refused and changes nothing, also when the client answers yes to every question', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const decisions: Array<Decision> = []
        // Even a kernel that trusts the plugin to hand on approvals has none to hand on here.
        const kernel = yield* makeKernel([mcpPlugin({ surfaces: { mcp: { mode: 'progressive', core: ['notes.*'] } } }), notesPlugin], {
          approvalIssuers: ['mcp'],
        }).pipe(Effect.provideService(DecisionLog, { record: decision => decisions.push(decision), recordsAllowed: () => true }))
        const asked: Array<McpSchema.ElicitRequestFormParams> = []
        const client = yield* connectAnswering({ kernel, onBehalfOf: local }, asked)

        const direct = yield* client.callTool({ name: 'notes.add', arguments: { text: 'from mcp' } })
        const forwarded = yield* client.callTool({ name: 'tools.call', arguments: { operation: 'notes.add', input: { text: 'from mcp' } } })
        for (const refused of [direct, forwarded]) {
          assert.isTrue(refused.isError)
          assert.match(textOf(refused), /notes\.add needs a human's approval/)
          assert.include(textOf(refused), '`notre tool notes.add \'{"text":"from mcp"}\'` in their own terminal')
        }

        assert.lengthOf(asked, 0)
        assert.deepStrictEqual(JSON.parse(textOf(yield* client.callTool({ name: 'notes.list', arguments: {} }))), [])
        assert.deepStrictEqual(
          decisions.filter(decision => decision.operationId === 'notes.add' && decision.approvedBy !== undefined),
          [],
        )
      }),
    ).pipe(Effect.provide(services())),
  )
})
