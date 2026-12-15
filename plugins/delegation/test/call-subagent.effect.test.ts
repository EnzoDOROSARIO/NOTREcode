import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { CallSubagent } from '../src/contracts.ts'
import { callSubagentItems } from '../src/ui-metadata.ts'
import { CallSubagentMessage, CallSubagentNoDeps, ReadCallSubagent } from '../src/ui/call-subagent.ts'

/**
 * The rest of a subagent call's timeline row, as dshfiles reads it (owner 2026-12-14): "claude-opus-5-5 Done · 1h 19m",
 * "Turn failed", a live time while it runs; a message's recipient and "Message queued"; a press opens its own thread.
 */

const minute = 60_000
const launch = (over: Partial<Extract<CallSubagent, { readonly _tag: 'Launch' }>>): CallSubagent => ({
  _tag: 'Launch',
  callId: 'land',
  name: 'Refusal slice X1 post-merge backstop',
  threadId: 'sub-land',
  model: 'claude-code/claude-opus-5-5',
  state: 'finished',
  startedAt: 0,
  finishedAt: 79 * minute,
  ...over,
})

const shown = (input: { readonly call: CallSubagent | null; readonly now: number; readonly inLine?: boolean }) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(CallSubagentNoDeps, {})
    s.expectHas(ReadCallSubagent.make({ delayMs: 0, newerThan: 0 })).resolve(
      ReadCallSubagent,
      CallSubagentMessage.Loaded({ call: input.call, inLine: input.inLine ?? false, readAt: 10, now: input.now }),
    )

    return s
  })

const part = (name: string) => Locator.attr('data-part', name)

describe('a subagent call’s row meta', () => {
  it.effect('fills the own meta of Claude Code’s launch and message tools from one island', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        callSubagentItems.map(item => item.slot),
        ['timeline.tool.meta:Agent', 'timeline.tool.meta:Task', 'timeline.tool.meta:SendMessage'],
      )
      assert.isTrue(callSubagentItems.every(item => item.source.module === '@notrecode/delegation/ui/call-subagent'))
    }),
  )

  it.effect('a finished launch reads its model and "Done · 1h 19m", and a press opens its own thread', () =>
    Effect.gen(function* () {
      const s = yield* shown({ call: launch({}), now: 90 * minute })
      s.expect(part('model')).toHaveText('claude-opus-5-5')
      s.expect(part('state')).toHaveText('Done · 1h 19m')
      s.click(Locator.attr('data-call-subagent', 'land')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'sub-land' } }))
      assert.lengthOf([...s.subscriptions], 0, 'a settled launch reads nothing more')
    }),
  )

  it.effect('a running launch counts its time live; a failed one says "Turn failed"', () =>
    Effect.gen(function* () {
      const running = yield* shown({ call: launch({ state: 'running', finishedAt: null }), now: 3 * minute + 12_000 })
      running.expect(part('state')).toHaveText('3m 12s')
      running.expect(part('state')).toHaveAttribute('data-state', 'running')
      assert.includeMembers([...running.subscriptions], ['poll', 'tick'])
      const failed = yield* shown({ call: launch({ state: 'failed', model: 'haiku' }), now: 90 * minute })
      failed.expect(part('state')).toHaveText('Turn failed')
      failed.expect(part('state')).toHaveAttribute('data-state', 'failed')
      failed.expect(part('model')).toHaveText('haiku')
    }),
  )

  it.effect('a message names the subagent it went to and whether it arrived, never the raw agent id', () =>
    Effect.gen(function* () {
      const queued = yield* shown({
        call: { _tag: 'Message', callId: 'm', recipient: 'land-10x-i', threadId: 'sub-land', delivery: 'queued' },
        now: 0,
      })
      queued.expect(part('recipient')).toHaveText('land-10x-i')
      queued.expect(part('state')).toHaveText('Message queued')
      const unknown = yield* shown({ call: { _tag: 'Message', callId: 'u', recipient: null, threadId: null, delivery: 'delivered' }, now: 0 })
      unknown.expect(part('recipient')).toHaveText('a subagent')
      unknown.expect(part('state')).toHaveText('Message delivered')
      unknown.expect(Locator.attr('type', 'button')).toBeAbsent()
    }),
  )

  it.effect('inside a group’s line, itself a button, it only reads', () =>
    Effect.gen(function* () {
      const s = yield* shown({ call: launch({}), now: 90 * minute, inLine: true })
      s.expect(part('state')).toHaveText('Done · 1h 19m')
      s.expect(Locator.attr('type', 'button')).toBeAbsent()
    }),
  )
})
