import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentsSend } from '@notrecode/agent-mail/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { RuntimeLocations } from '@notrecode/runtime-contracts/profile'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Path, Schedule, Schema } from 'effect'
import { relayedAsks } from '../src/asks.ts'
import { workstreamThread } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * Owner 2026-12-17: rules alone did not get the owner's asks captured, so the relay does it. A mail from an orchestrator's
 * thread (`relayThreads`) becomes one open ask per bullet the judge passes, with the verdict as its `reason:`, linked to
 * the thread it was posted to; a bullet that paraphrases an open ask links that ask instead. An executor shares the
 * orchestrator's MCP sender id, so only the sending thread tells them apart: its mail captures nothing.
 */

const asks = ['---', 'work: workstream', 'id: ws102030', '---', '# Asks', '', '- [ ] Files: reveal in Finder ^aaaa0001 state:open'].join('\n')

const runtimeInfo = defineOperation({
  id: 'runtime.info',
  kind: 'query',
  description: 'fixture',
  input: Schema.Struct({}),
  output: Schema.Struct({ project: Schema.NullOr(Schema.String) }),
})

/** `to` is `<sending thread>><receiving thread>`: every mail comes from the one MCP sender, as on a real install. */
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
          const [fromThread, thread] = (input.to ?? '').split('>')
          return Effect.succeed({
            id: `mail-${fromThread ?? ''}`,
            from: { id: 'mcp:claude-code', kind: 'mcp' },
            fromThread: fromThread ?? null,
            to: `thread:${thread ?? ''}`,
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

const RulesAsk = defineOperation({
  id: 'decide.ask',
  kind: 'mutation',
  description: 'A rules judge: an acknowledgement is no ask.',
  input: Schema.Struct({ question: Schema.String, criteria: Schema.String, evidence: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({
    verdict: Schema.String,
    reason: Schema.String,
    decidedBy: Schema.String,
    model: Schema.NullOr(Schema.String),
    costMicros: Schema.Int,
  }),
})

const rulesJudge = definePlugin({
  id: 'relay-test-judge',
  version: '0.0.0',
  operations: [RulesAsk],
  setup: Effect.succeed([
    contribute(RulesAsk).impl({
      name: 'rules',
      strength: 'default',
      run: input => {
        const thanks = (input.evidence ?? '').startsWith('Thanks')
        return Effect.succeed({
          verdict: thanks ? 'fail' : 'pass',
          reason: thanks ? 'an acknowledgement' : 'asks for a "change"',
          decidedBy: 'rules',
          model: null,
          costMicros: 0,
        })
      },
    }),
  ]),
})

const body = 'Two things:\n- Files: reveal it in the Finder\n- Branch map: draw the landed stacks folded\n- Thanks for the quick fix there'

/** What the relay captured: the one asks file under the installation's data directory, never the checkout. */
const capturedOf = (dataDir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = path.join(dataDir, 'workstream', 'asks')
    const names = yield* fs.readDirectory(folder)
    assert.strictEqual(names.length, 1, 'one captured asks file per repository')
    return yield* fs.readFileString(path.join(folder, names[0] ?? ''))
  })

const scene = <A, E>(
  judge: boolean,
  run: (input: {
    readonly kernel: Effect.Success<ReturnType<typeof makeKernel>>
    readonly captured: Effect.Effect<string, unknown, FileSystem.FileSystem | Path.Path>
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    const file = path.join(root, 'plans', 'work', 'asks.md')
    yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
    yield* fs.writeFileString(file, asks)
    const home = yield* fs.makeTempDirectoryScoped()
    const dataDir = path.join(home, 'data')
    const database = path.join(home, 'workstream.db')
    yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([mailFixture(root), ...(judge ? [rulesJudge] : []), workstreamPlugin({ relayThreads: ['t-orchestrator'] })])
      yield* run({ kernel, captured: capturedOf(dataDir) })
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: database })), Effect.provideService(RuntimeLocations, { home, dataDir, project: root }))

    // The installed checkout stays clean: `installation.update` refuses a dirty one (checkout-update.ts).
    assert.strictEqual(yield* fs.readFileString(file), asks, 'a relayed capture leaves the checkout file unchanged')
    assert.deepStrictEqual(
      yield* fs.readDirectory(root, { recursive: true }),
      ['plans', 'plans/work', 'plans/work/asks.md'].map(each => path.normalize(each)),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const linkedTo = (kernel: Effect.Success<ReturnType<typeof makeKernel>>, threadId: string, count: number) =>
  kernel.invoke(workstreamThread, { threadId }).pipe(
    Effect.filterOrFail(work => work.nodes.length === count),
    Effect.retry({ schedule: Schedule.spaced('20 millis'), times: 300 }),
  )

describe('relayed owner asks', () => {
  it('proposes one ask per bullet, and the whole message as one ask when it has none', () => {
    assert.deepStrictEqual(relayedAsks(body), ['Files: reveal it in the Finder', 'Branch map: draw the landed stacks folded', 'Thanks for the quick fix there'])
    assert.deepStrictEqual(relayedAsks('Ship it. Then tell me.\n\nThanks'), ['Ship it. Then tell me. Thanks'])
  })

  it.live(
    "captures each bullet the judge passes from the orchestrator's thread, with its verdict, and nothing from an executor sharing its sender",
    () =>
      scene(true, ({ kernel, captured }) =>
        Effect.gen(function* () {
          yield* kernel.invoke(agentsSend, { to: 't-executor>t-other', body: '- Branch map: an executor report bullet' })
          yield* kernel.invoke(agentsSend, { to: 't-orchestrator>t-relay', body })

          const linked = yield* linkedTo(kernel, 't-relay', 2)
          const fresh = linked.nodes.find(node => node.id !== 'aaaa0001')
          assert.deepStrictEqual(
            linked.nodes.map(node => node.id).filter(id => id === 'aaaa0001'),
            ['aaaa0001'],
            'a paraphrase of an open ask links that ask',
          )
          assert.strictEqual(fresh?.kind, 'ask')

          const written = yield* captured
          assert.include(
            written,
            `Branch map: draw the landed stacks folded ^${fresh?.id ?? ''} state:open seen:#42900 reason:"judge pass (rules): asks for a change"`,
          )
          assert.notInclude(written, 'Thanks for the quick fix', 'a bullet the judge fails is not stored')
          assert.notInclude(written, 'Two things')
          assert.notInclude(written, 'an executor report bullet')
          assert.deepStrictEqual((yield* kernel.invoke(workstreamThread, { threadId: 't-other' })).nodes, [])
        }),
      ),
    30_000,
  )

  it.live(
    'keeps every bullet when no judge is loaded, and says so on the ask',
    () =>
      scene(false, ({ kernel, captured }) =>
        Effect.gen(function* () {
          yield* kernel.invoke(agentsSend, { to: 't-orchestrator>t-relay', body: 'Thanks for the quick fix there' })
          const linked = yield* linkedTo(kernel, 't-relay', 1)
          assert.include(yield* captured, `Thanks for the quick fix there ^${linked.nodes[0]?.id ?? ''} state:open seen:#42900 reason:"relayed; no judge"`)
        }),
      ),
    30_000,
  )
})
