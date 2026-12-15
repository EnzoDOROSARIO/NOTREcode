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

/** The guard decisions `notes.add` produced, in order: the `Ask`s a call met, then the `Allow`s an approval bought. */
const addVerdicts = (decisions: ReadonlyArray<Decision>) => decisions.filter(decision => decision.operationId === 'notes.add')

const withDecisions = (decisions: Array<Decision>) =>
  makeKernel([mcpPlugin({ defaultExposures: false }), notesPlugin], { approvalIssuers: ['mcp'] }).pipe(
    // The kernel hands guard decisions to the log it was built with, so a transport's calls land here too.
    Effect.provideService(DecisionLog, { record: decision => decisions.push(decision), recordsAllowed: () => true }),
  )

describe('MCP elicitation approve path', () => {
  it.live('an Ask the client approves asks once, runs the call once and records the approval', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const decisions: Array<Decision> = []
        const kernel = yield* withDecisions(decisions)
        const asked: Array<McpSchema.ElicitRequestFormParams> = []
        const client = yield* connectAnswering({ kernel, onBehalfOf: local, answer: 'accept' }, asked)

        const added = yield* client.callTool({ name: 'notes.add', arguments: { text: 'from mcp' } })
        assert.isNotTrue(added.isError)
        assert.deepStrictEqual(JSON.parse(textOf(added)), { id: 'n1', text: 'from mcp' })

        // The server asked the client's user once, naming the operation and the guard's reason, with the approve form.
        assert.lengthOf(asked, 1)
        assert.strictEqual(asked[0]?.message, 'notes.add asks for approval: MCP callers need approval to add notes. Approve this call?')
        assert.deepStrictEqual(Object.keys(asked[0]?.requestedSchema.properties ?? {}), ['approve'])

        // The approved call ran once, not twice: one note.
        const listed = yield* client.callTool({ name: 'notes.list', arguments: {} })
        assert.lengthOf(JSON.parse(textOf(listed)), 1)

        // Both guards asked on the attempt that was refused; the re-run was admitted and recorded who approved it.
        const verdicts = addVerdicts(decisions)
        assert.sameMembers(
          [...new Set(verdicts.filter(decision => decision.verdict._tag === 'Ask').map(decision => decision.contribution))],
          ['notes/mcp-needs-approval', 'mcp/caller-writes:notes.add'],
        )
        assert.deepStrictEqual(
          verdicts.filter(decision => decision.verdict._tag === 'Allow').map(decision => [decision.contribution, decision.approvedBy]),
          [['notes/mcp-needs-approval', 'alice']],
        )
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a declined Ask asks once, writes nothing and records no approval', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const decisions: Array<Decision> = []
        const kernel = yield* withDecisions(decisions)
        const asked: Array<McpSchema.ElicitRequestFormParams> = []
        const client = yield* connectAnswering({ kernel, onBehalfOf: local, answer: 'decline' }, asked)

        const refused = yield* client.callTool({ name: 'notes.add', arguments: { text: 'from mcp' } })
        assert.isTrue(refused.isError)
        assert.match(textOf(refused), /notes\.add needs a human's approval \(MCP callers need approval to add notes\)/)
        assert.lengthOf(asked, 1)
        assert.lengthOf(JSON.parse(textOf(yield* client.callTool({ name: 'notes.list', arguments: {} }))), 0)
        assert.deepStrictEqual(
          addVerdicts(decisions).filter(decision => decision.verdict._tag === 'Allow'),
          [],
        )
      }),
    ).pipe(Effect.provide(services())),
  )
})
