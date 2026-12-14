import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { CallSubagents } from '../src/call-subagents.ts'

/**
 * A thread's subagent calls as their timeline rows read them (dshfiles' rows, owner 2026-12-14): a launch names its
 * subagent, its model and where it stands; a `SendMessage` names whom it went to, never the raw agent id, and whether it
 * arrived.
 */

const agentOf = { id: 'agent:claude', kind: 'agent' as const, installation: null }
let seq = 0
const step = (runId: string, at: number, parts: Message['parts']): Message => ({
  id: `m${++seq}`,
  thread: 't',
  seq,
  parts: [{ _tag: 'Extension', kind: 'agent.step', data: { runId, step: seq, model: { provider: 'claude-code', model: 'claude-opus-5-5' } } }, ...parts],
  author: agentOf,
  onBehalfOf: null,
  correlationId: runId,
  at,
})

const started = (callId: string, activity: { readonly background: boolean; readonly agentId?: string; readonly model?: string }): Message['parts'][number] => ({
  _tag: 'Extension',
  kind: 'agent.subagent',
  data: { parent: callId, activity: { _tag: 'Started', name: null, task: null, model: activity.model ?? null, ...activity } },
})

/** Claude Code's `SendMessage` answer: one text block holding its JSON. */
const sendAnswer = (message: string) => ({ content: [{ type: 'text', text: JSON.stringify({ success: true, message }) }] })

const minute = 60_000

const thread: ReadonlyArray<Message> = [
  step('run-1', 0, [
    { _tag: 'ToolCall', callId: 'land', tool: 'Agent', input: { description: 'Refusal slice X1 post-merge backstop', run_in_background: true } },
    started('land', { background: true }),
    { _tag: 'ToolCall', callId: 'watch', tool: 'Agent', input: { description: 'Watch system baseline on 4 shards', model: 'haiku' } },
    started('watch', { background: false }),
    { _tag: 'ToolCall', callId: 'run', tool: 'Bash', input: { command: 'ls' } },
  ]),
  // Its `task_started` names the agent id a message later goes to; the launch's own answer never reaches the thread.
  step('run-1', 1_000, [started('land', { background: true, agentId: 'a37375830eac894ae' })]),
  step('run-1', 2_000, [{ _tag: 'Extension', kind: 'agent.subagent-thread', data: { parent: 'land', threadId: 'sub-land' } }]),
  step('run-1', 3_000, [{ _tag: 'ToolResult', callId: 'watch', output: { status: 'failed', summary: 'route broken' }, isError: true }]),
  step('run-2', 10 * minute, [
    { _tag: 'ToolCall', callId: 'queued', tool: 'SendMessage', input: { to: 'a37375830eac894ae', summary: 'Third fix', message: 'go on' } },
    { _tag: 'ToolCall', callId: 'teammate', tool: 'SendMessage', input: { to: 'reviewer', message: 'look' } },
    { _tag: 'ToolCall', callId: 'unknown', tool: 'SendMessage', input: { to: 'a0c353df7a619eb94', message: 'hello?' } },
    { _tag: 'ToolCall', callId: 'pending', tool: 'SendMessage', input: { to: 'a37375830eac894ae', message: 'and this' } },
  ]),
  step('run-2', 10 * minute + 500, [
    { _tag: 'ToolResult', callId: 'queued', output: sendAnswer('Message queued for delivery to a37375830eac894ae at its next tool round.'), isError: false },
    { _tag: 'ToolResult', callId: 'teammate', output: sendAnswer('Resuming agent reviewer'), isError: false },
    { _tag: 'ToolResult', callId: 'unknown', output: 'No agent named a0c353df7a619eb94', isError: true },
  ]),
  step('run-1', 79 * minute, [{ _tag: 'ToolResult', callId: 'land', output: { status: 'completed', summary: 'landed' }, isError: false }]),
]

describe('CallSubagents.of', () => {
  it.effect('a launch reads its subagent: name, own thread, model and state, with its start and end for the duration', () =>
    Effect.sync(() => {
      const calls = CallSubagents.of({ messages: thread, settled: () => true, now: 80 * minute })
      const land = calls.find(call => call.callId === 'land')
      assert.deepStrictEqual(land, {
        _tag: 'Launch',
        callId: 'land',
        name: 'Refusal slice X1 post-merge backstop',
        threadId: 'sub-land',
        model: 'claude-code/claude-opus-5-5',
        state: 'finished',
        startedAt: 0,
        finishedAt: 79 * minute,
      })
      assert.deepInclude(
        calls.find(call => call.callId === 'watch'),
        { _tag: 'Launch', state: 'failed', model: 'haiku', threadId: null, finishedAt: 3_000 },
      )
      assert.isUndefined(
        calls.find(call => call.callId === 'run'),
        'a call that starts no subagent is no row of these',
      )
    }),
  )

  it.effect('a launch still at work is running, with no end yet, while its turn runs', () =>
    Effect.sync(() => {
      const calls = CallSubagents.of({ messages: thread.slice(0, 3), settled: () => false, now: 5 * minute })
      assert.deepInclude(
        calls.find(call => call.callId === 'land'),
        { state: 'running', finishedAt: null },
      )
    }),
  )

  it.effect('a message names its recipient by the subagent it went to, and says whether it arrived', () =>
    Effect.sync(() => {
      const messages = CallSubagents.of({ messages: thread, settled: () => true, now: 80 * minute }).filter(call => call._tag === 'Message')
      assert.deepStrictEqual(messages, [
        { _tag: 'Message', callId: 'queued', recipient: 'Refusal slice X1 post-merge backstop', threadId: 'sub-land', delivery: 'queued' },
        // A teammate Claude names by name reads as that name.
        { _tag: 'Message', callId: 'teammate', recipient: 'reviewer', threadId: null, delivery: 'delivered' },
        // An agent id nothing in the thread names reads as no name, never as the raw id.
        { _tag: 'Message', callId: 'unknown', recipient: null, threadId: null, delivery: 'failed' },
        { _tag: 'Message', callId: 'pending', recipient: 'Refusal slice X1 post-merge backstop', threadId: 'sub-land', delivery: 'sending' },
      ])
    }),
  )

  it.effect("a foreground launch's answer names its agent id too, so a later message to it reads its name", () =>
    Effect.sync(() => {
      const foreground = [
        step('run-9', 0, [{ _tag: 'ToolCall', callId: 'fg', tool: 'Agent', input: { description: 'Map the plugin' } }, started('fg', { background: false })]),
        step('run-9', 100, [{ _tag: 'ToolResult', callId: 'fg', output: { text: 'Done.\nagentId: a42 (internal ID)' }, isError: false }]),
        step('run-9', 200, [{ _tag: 'ToolCall', callId: 'again', tool: 'SendMessage', input: { to: 'a42', message: 'more' } }]),
      ]
      const message = CallSubagents.of({ messages: foreground, settled: () => true, now: 300 }).find(call => call.callId === 'again')
      assert.deepInclude(message, { recipient: 'Map the plugin', delivery: 'sending' })
    }),
  )
})

describe('CallSubagents.launchingRuns', () => {
  it('names each turn whose steps started a subagent once, and no other', () => {
    assert.deepStrictEqual(CallSubagents.launchingRuns(thread), ['run-1'])
  })
})
