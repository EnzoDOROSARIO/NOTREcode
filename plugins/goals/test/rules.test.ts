import { assert, describe, it } from '@effect/vitest'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import type { Message } from '@notrecode/threads/contracts'
import { Schema } from 'effect'
import { type Goal, goalExposures, GoalRules, operations } from '../src/index.ts'

const { accountRound, reportBlock, roundOutput, roundPrompt } = GoalRules

const message = (parts: Message['parts']): Message => ({
  id: 'm',
  thread: 't',
  seq: 1,
  parts,
  author: { id: 'agent:default', kind: 'agent', installation: null },
  onBehalfOf: null,
  correlationId: 'run/step:1:model',
  at: 0,
})

const goal: Goal = {
  id: '6f1c2d3e-0000-4000-8000-000000000001',
  threadId: 't1',
  objective: 'Ship the release notes.',
  phase: 'paused',
  revision: 7,
  rounds: 4,
  maxRounds: 20,
  idleRounds: 3,
  blockReports: 0,
  reason: { code: 'stalled', message: '3 rounds in a row produced no new messages, evidence or diff' },
  evidence: null,
  triggerId: 'goal-6f1c2d3e-0000-4000-8000-000000000001',
  budgetId: null,
  owner: 'alice',
  createdBy: 'alice',
  createdAt: 0,
  updatedAt: 0,
}

const renderOf = (operation: string, output: typeof Schema.Json.Type) => {
  const entry = goalExposures.find(each => each._tag === 'Tool' && each.operation === operation)
  if (entry === undefined || entry._tag !== 'Tool' || entry.render === undefined) throw new Error(`${operation} has no render`)
  return renderOutput({ spec: entry.render, output })?.lines.map(line => line.text) ?? []
}

describe('goal rules', () => {
  it('counts idle rounds: nothing, or exactly the previous output, until the threshold', () => {
    const said = roundOutput([message([{ _tag: 'Text', text: 'still thinking' }])])
    const empty = roundOutput([message([{ _tag: 'Text', text: '  ' }])])
    assert.strictEqual(empty.signals, 0)
    assert.deepStrictEqual(accountRound({ previousFingerprint: null, idleRounds: 0, output: said, threshold: 3 }), {
      idle: false,
      idleRounds: 0,
      stalled: false,
    })
    assert.deepStrictEqual(accountRound({ previousFingerprint: said.fingerprint, idleRounds: 1, output: said, threshold: 3 }), {
      idle: true,
      idleRounds: 2,
      stalled: false,
    })
    assert.deepStrictEqual(accountRound({ previousFingerprint: 'x', idleRounds: 2, output: empty, threshold: 3 }), { idle: true, idleRounds: 3, stalled: true })
    const tool = roundOutput([message([{ _tag: 'ToolCall', callId: 'c', tool: 'fs_read', input: { path: 'a' } }])])
    assert.deepStrictEqual(
      accountRound({ previousFingerprint: said.fingerprint, idleRounds: 2, output: tool, threshold: 3 }).idleRounds,
      0,
      'a tool-only round is progress',
    )
  })

  it('counts block reports once per round and only in consecutive rounds', () => {
    assert.deepStrictEqual(reportBlock({ round: 1, lastReportRound: null, reports: 0, needed: 3 }), { reports: 1, blocked: false })
    assert.deepStrictEqual(reportBlock({ round: 1, lastReportRound: 1, reports: 1, needed: 3 }), { reports: 1, blocked: false })
    assert.deepStrictEqual(reportBlock({ round: 3, lastReportRound: 2, reports: 2, needed: 3 }), { reports: 3, blocked: true })
    assert.deepStrictEqual(reportBlock({ round: 5, lastReportRound: 3, reports: 2, needed: 3 }), { reports: 1, blocked: false }, 'a gap starts over')
  })

  it('lets an agent complete only an active or round-limited goal, and names a failed round in the stall reason', () => {
    assert.deepStrictEqual(
      [
        GoalRules.agentMayComplete({ phase: 'active', reason: null }),
        GoalRules.agentMayComplete({ phase: 'blocked', reason: { code: 'round-limit' } }),
        GoalRules.agentMayComplete({ phase: 'blocked', reason: { code: 'user' } }),
        GoalRules.agentMayComplete({ phase: 'blocked', reason: { code: 'reported' } }),
        GoalRules.agentMayComplete({ phase: 'paused', reason: { code: 'stalled' } }),
      ],
      [true, true, false, false, false],
    )
    assert.strictEqual(GoalRules.stallMessage({ idleRounds: 3, failure: null }), '3 rounds in a row produced no new messages, evidence or diff')
    assert.include(GoalRules.stallMessage({ idleRounds: 3, failure: 'EMPTY_RESPONSE' }), 'the last one failed: EMPTY_RESPONSE')
  })

  it('tells the agent the round, the objective and the tools', () => {
    const prompt = roundPrompt({ objective: 'Ship it.', round: 2, maxRounds: 5, blockedAfterRounds: 3 })
    assert.match(prompt, /^<goal_round>\nGoal: Ship it\.\nRound: 2\/5\n/)
    assert.include(prompt, 'goals_complete')
    assert.include(prompt, 'for 3 consecutive rounds')
  })

  it('renders goals for the CLI, the TUI and the palette', () => {
    assert.deepStrictEqual(renderOf('goals.get', { goal: null, events: [] }), [
      'no goal on this thread; `notre goals create <thread> --objective "…"` starts one.',
    ])
    assert.deepStrictEqual(renderOf('goals.get', { goal, events: [{ seq: 1, at: 0, kind: 'created', by: 'alice', detail: 'Ship the release notes.' }] }), [
      `goal ${goal.id} · paused · round 4/20 · idle 3`,
      `thread t1 · trigger ${goal.triggerId}`,
      'Ship the release notes.',
      'stalled: 3 rounds in a row produced no new messages, evidence or diff',
      '',
      '1970-01-01T00:00:00.000Z\tcreated\talice\tShip the release notes.',
    ])
    assert.deepStrictEqual(renderOf('goals.list', [goal]), [
      '6f1c2d3e\tpaused\t4/20\tShip the release notes.\t(stalled: 3 rounds in a row produced no new messages, evidence or diff)',
    ])
  })

  it('offers every operation input as a JSON-Schema tool input', () => {
    for (const operation of operations) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isDefined(document.schema)
    }
  })
})
