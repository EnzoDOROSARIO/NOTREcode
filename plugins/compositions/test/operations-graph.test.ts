import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'

/**
 * The Operations frame's Graph view (owner round 30: the plan as nodes, like the GitHub Actions graph or n8n, in addition
 * to the phase table): one lane per phase in the order a call runs them, a node per contribution, the guards' combine
 * rule on their lane, the winning implementation marked and the shadowed and skipped ones kept with their reason. This
 * is the part that decides the lanes, run here on the same file the frame loads on first use.
 */

type Plan = Parameters<typeof globalThis.operationsGraph.lanes>[0]

const step = (contribution: string, phase: string, placedBy: ReadonlyArray<string>) => ({
  contribution,
  plugin: contribution.slice(0, contribution.indexOf('/')),
  phase,
  scope: 'installation',
  placedBy,
})

const plan: Plan = {
  operationId: 'agent.context.inject',
  generation: 4,
  planHash: 'h',
  direct: false,
  steps: [
    step('backlog/backlog-mentions', 'finalize', ['band:default', 'tie:authority,id']),
    step('agent-loop/running-step-only', 'admit', ['unordered: verdicts combine as Deny > Ask > Defer > Allow']),
    step('members/admit-agent', 'admit', ['unordered: verdicts combine as Deny > Ask > Defer > Allow']),
    step('agent-loop/snapshot', 'impl', ['winner']),
    step('trace/timing', 'around', ['band:outer']),
    step('skills/slash-skills', 'finalize', ['band:default', 'after:backlog/backlog-mentions']),
  ],
  impl: { winner: 'agent-loop/snapshot', shadowed: [{ contribution: 'legacy/snapshot', lostBecause: 'lower authority' }] },
  skipped: [{ contribution: 'remote/forward', why: 'scope: remote callers only' }],
}

const view = Effect.promise(async () => {
  // The frame loads it as a classic script, which publishes its functions on the global object.
  await import('../ui/operations-graph.js')
  return globalThis.operationsGraph
})

describe('Operations frame graph', () => {
  it.effect('one lane per phase in call order, its nodes in plan order; a phase nobody contributes to has no lane', () =>
    Effect.gen(function* () {
      const { lanes } = yield* view
      const drawn = lanes(plan)
      assert.deepStrictEqual(
        drawn.map(lane => [lane.phase, lane.nodes.map(node => node.contribution)]),
        [
          ['admit', ['agent-loop/running-step-only', 'members/admit-agent']],
          ['around', ['trace/timing']],
          ['impl', ['agent-loop/snapshot', 'legacy/snapshot']],
          ['finalize', ['backlog/backlog-mentions', 'skills/slash-skills']],
          ['skipped', ['remote/forward']],
        ],
      )
    }),
  )

  it.effect('guards are a set under their combine rule; ordered phases number their nodes; the winner and the losers say so', () =>
    Effect.gen(function* () {
      const { lanes } = yield* view
      const [admit, around, impl, finalize, skipped] = lanes(plan)
      assert.strictEqual(admit?.note, 'verdicts combine as Deny > Ask > Defer > Allow')
      assert.deepStrictEqual(
        admit?.nodes.map(node => [node.index, node.reason, node.state]),
        [
          [null, '', 'runs'],
          [null, '', 'runs'],
        ],
      )
      assert.deepStrictEqual(
        around?.nodes.map(node => [node.index, node.name, node.plugin]),
        [[1, 'timing', 'trace']],
      )
      assert.deepStrictEqual(
        impl?.nodes.map(node => [node.state, node.reason]),
        [
          ['wins', ''],
          ['shadowed', 'lower authority'],
        ],
      )
      assert.deepStrictEqual(
        finalize?.nodes.map(node => [node.index, node.reason]),
        [
          [1, 'band:default, tie:authority,id'],
          [2, 'band:default, after:backlog/backlog-mentions'],
        ],
      )
      assert.deepStrictEqual(
        skipped?.nodes.map(node => [node.state, node.plugin, node.reason]),
        [['skipped', 'remote', 'scope: remote callers only']],
      )
    }),
  )
})
