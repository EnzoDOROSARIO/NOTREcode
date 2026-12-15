import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { runsGet } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope, Schema } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

/** Two mutations whose guards ask: one titled as a plugin would title a tool, one with no title at all. */
const fixtureJournal = defineOperation({
  id: 'fixture.journal',
  kind: 'mutation',
  description: 'Appends a note to the fixture journal. Runs only when the user asked.',
  input: Schema.Struct({ note: Schema.String }),
  output: Schema.Struct({ written: Schema.String }),
})

const fixtureTally = defineOperation({
  id: 'fixture.tally',
  kind: 'mutation',
  description: 'Adds one to the fixture tally. Runs only when the user asked.',
  input: Schema.Struct({}),
  output: Schema.Struct({ tally: Schema.Int }),
})

/** The parked call a person answers: `title` is what the tool exposure says the call is called. */
const asksPlugin = definePlugin({
  id: 'fixture-asks',
  version: '1.0.0',
  operations: [fixtureJournal, fixtureTally],
  setup: Effect.succeed([
    exposeTools({ name: 'fixture-asks', entries: [{ _tag: 'Tool', operation: fixtureJournal.id, title: 'Write to the fixture journal' }] }),
    contribute(fixtureJournal).admit({
      name: 'ask-before-journal',
      guard: () => Effect.succeed(Verdict.ask('fixture.journal appends to the fixture journal; approve this call to let the turn continue.')),
    }),
    contribute(fixtureJournal).impl({ name: 'journal', run: input => Effect.succeed({ written: input.note }) }),
    contribute(fixtureTally).admit({
      name: 'ask-before-tally',
      guard: () => Effect.succeed(Verdict.ask('fixture.tally adds one to the tally; approve this call to let the turn continue.')),
    }),
    contribute(fixtureTally).impl({ name: 'tally', run: () => Effect.succeed({ tally: 1 }) }),
  ]),
})

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)))

/** The reason the run parks with: the one sentence the web card and the TUI both print. */
const reasonOf = (tool: string, params: Record<string, string>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    return yield* session(
      {
        home: dirs.home,
        workspace: dirs.workspace,
        agentLoop: { agents: [{ id: 'default', model, tools: ['fixture.journal', 'fixture.tally'] }] },
        plugins: [asksPlugin],
        turns: [{ toolCalls: [{ name: tool, params }] }, { text: ['done'] }],
      },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'write a note' })
        yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'write a note' }] })
        const parked = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
        assert.strictEqual(parked.state, 'waitingApproval')
        const detail = yield* kernel.invoke(runsGet, { runId: parked.runId })

        return detail.pendingApproval?.reason ?? ''
      }),
    )
  })

describe('the approval sentence', () => {
  live('says who wants to do what, in the words the tool is titled with', () =>
    Effect.gen(function* () {
      const reason = yield* reasonOf('fixture_journal', { note: 'one' })
      assert.notInclude(reason, 'default wants', 'the agent id alone is not a name a person reads')
      assert.notInclude(reason, 'fixture.journal:', 'the operation id is not crammed in front of the reason')
      assert.include(reason, 'The agent wants to write to the fixture journal')
      assert.include(reason, 'approve this call to let the turn continue', "the guard's own words survive")
    }),
  )

  live('names the call by its operation id when its plugin gave it no title', () =>
    Effect.gen(function* () {
      const reason = yield* reasonOf('fixture_tally', {})
      assert.include(reason, 'The agent wants to run fixture.tally')
      assert.include(reason, 'approve this call to let the turn continue')
    }),
  )
})
