import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentsSend } from '@notrecode/agent-mail/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Path, Schedule, Schema } from 'effect'
import { relayedAsksText } from '../src/asks.ts'
import { workstreamThread } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * Owner 2026-12-17: rules alone did not get the owner's asks captured, so the relay does it. A mail an orchestrator sends
 * over MCP becomes one open ask per bullet in the project's asks file, linked to the thread it was posted to; a bullet
 * that paraphrases an open ask links that ask instead. Mail from anyone else captures nothing.
 */

const asks = ['---', 'work: workstream', 'id: ws102030', '---', '# Asks', '', '- [ ] Files: reveal in Finder ^aaaa0001 state:open'].join('\n')

const runtimeInfo = defineOperation({
  id: 'runtime.info',
  kind: 'query',
  description: 'fixture',
  input: Schema.Struct({}),
  output: Schema.Struct({ project: Schema.NullOr(Schema.String) }),
})

const mailFixture = (project: string) =>
  definePlugin({
    id: 'mail-fixture',
    version: '1.0.0',
    operations: [agentsSend, runtimeInfo],
    setup: Effect.succeed([
      contribute(runtimeInfo).impl({ name: 'fixture', run: () => Effect.succeed({ project }) }),
      contribute(agentsSend).impl({
        name: 'fixture',
        run: input => {
          const [sender, thread] = (input.to ?? '').split('>')
          return Effect.succeed({
            id: `mail-${thread}`,
            from: { id: sender ?? '', kind: 'mcp' },
            fromThread: null,
            to: `thread:${thread}`,
            toKind: 'thread',
            thread: thread ?? null,
            agent: null,
            body: input.body,
            replyTo: null,
            depth: 1,
            state: 'delivered',
            reason: null,
            messageId: null,
            runId: null,
            answerId: null,
            createdAt: 42_900,
            deliveredAt: null,
            readAt: null,
            answeredAt: null,
          })
        },
      }),
    ]),
  })

const body = 'Two things:\n- Files: reveal it in the Finder\n- Branch map: draw the landed stacks folded'

describe('relayed owner asks', () => {
  it('proposes one ask per bullet, and the whole message as one ask when it has none', () => {
    assert.strictEqual(relayedAsksText(body), '- Files: reveal it in the Finder\n- Branch map: draw the landed stacks folded')
    assert.strictEqual(relayedAsksText('Ship it. Then tell me.\n\nThanks'), '- Ship it. Then tell me. Thanks')
  })

  it.live('captures each bullet of an orchestrator mail as an open ask linked to the receiving thread, and nothing from anyone else', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const file = path.join(root, 'plans', 'work', 'asks.md')
      yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
      yield* fs.writeFileString(file, asks)
      const database = path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db')

      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([mailFixture(root), workstreamPlugin()])
        yield* kernel.invoke(agentsSend, { to: 'agent:peer>t-other', body: '- Not the owner talking' })
        yield* kernel.invoke(agentsSend, { to: 'mcp:claude-code>t-relay', body })

        const linked = yield* kernel.invoke(workstreamThread, { threadId: 't-relay' }).pipe(
          Effect.filterOrFail(work => work.nodes.length === 2),
          Effect.retry({ schedule: Schedule.spaced('20 millis'), times: 150 }),
        )
        const fresh = linked.nodes.find(node => node.id !== 'aaaa0001')
        assert.deepStrictEqual(
          linked.nodes.map(node => node.id).filter(id => id === 'aaaa0001'),
          ['aaaa0001'],
          'a paraphrase of an open ask links that ask',
        )
        assert.strictEqual(fresh?.kind, 'ask')

        const written = yield* fs.readFileString(file)
        assert.include(written, `Branch map: draw the landed stacks folded ^${fresh?.id ?? ''}`)
        assert.notInclude(written, 'Two things')
        assert.notInclude(written, 'Not the owner talking')
        assert.deepStrictEqual((yield* kernel.invoke(workstreamThread, { threadId: 't-other' })).nodes, [])
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
