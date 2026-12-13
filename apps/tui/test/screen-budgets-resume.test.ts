import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop/contracts'
import { localConnection } from '@notrecode/sdk'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * Resuming what a budget held, from the terminal (the twin of the web's Resume on a budget's held runs): `/budgets` lists
 * each held run under the budget that held it, and `r` takes two presses — the first arms the key while the row under it
 * names the budget and its spend, the second resumes. Nothing is mocked: a real turn's model call reaches the `calls`
 * budget, the plugin pauses that run, and the hold the screen lists is the row the plugin stored.
 */

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const onScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'budgets' && settled(seen)
const armed = (seen: Seen) => onScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'r'
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * One `calls` budget over the whole installation, with room for a single call: the turn's model call is recorded, the
 * budget reaches 100 % and pauses the run at its next step, so the budget holds it for a person's approval.
 */
const config = {
  plugins: {
    builtin: {
      inbox: { enabled: false },
      budgets: { config: { budgets: [{ id: 'calls-cap', scope: 'installation', metric: 'calls', window: 'total', limit: 1 }] } },
    },
  },
}

describe('resuming a held run from the budgets screen', () => {
  live(
    'lists the held run under its budget and resumes it on the second r',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['one answer'] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        // One real turn: its model call spends the only call the budget allows, so the run pauses and the budget holds it.
        // The run id is the test's own, so the frames it snapshots do not carry a fresh uuid.
        const thread = yield* connection.invoke(threadsCreate, { title: 'capped' })
        yield* connection.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'one' }] })
        const held = yield* connection.invoke(agentRun, { threadId: thread.id, runId: 'held-by-calls-cap', wait: true })
        assert.strictEqual(held.state, 'paused', 'the model call that reached 100 % committed; the next step did not start')
        assert.strictEqual(held.runId, 'held-by-calls-cap')

        const shortRun = held.runId.slice(0, 8)
        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.model.selected === null, 'the ready runtime')

        yield* term.type('/budgets')
        yield* term.press('return')
        // The status line reads the installation budget with no thread open; it answers once its plugins loaded.
        const opened = yield* frameMatching(frames, seen => onScreen(seen) && seen.text.includes('↻') && seen.text.includes('budget 100%'), 'the held run')
        assert.include(opened.text, 'Budgets · exhausted · 2', 'the title counts the budget and the run it holds as rows')
        assert.include(opened.text, '✗ calls-cap')
        assert.include(opened.text, '1 / 1 calls · 100% · 0 left · 1 held')
        assert.include(opened.text, `↻ ${shortRun}`)
        assert.include(opened.text, 'calls-cap · 1 / 1 calls · 100% · paused', 'the held row names the budget, the spend it read and how it was stopped')
        yield* snapshot('budgets-resume-held', opened)

        // Down to the held run, then one `r`: the key arms with the budget and its spend on screen, and calls nothing.
        yield* term.press('down')
        yield* frameMatching(
          frames,
          seen => onScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.index === 1,
          'the held run under the cursor',
        )
        yield* term.type('r')
        const asked = yield* frameMatching(frames, armed, 'the armed resume')
        assert.strictEqual(asked.model.overlay._tag === 'Screen' ? asked.model.overlay.index : -1, 1, 'the held run is the row under the budget')
        assert.include(asked.text, 'press r again to run it · any other key cancels')
        assert.include(asked.text, `↻ ${shortRun}`)
        assert.notInclude(asked.text, 'budgets.resume')
        yield* snapshot('budgets-resume-armed', asked)

        // The second `r` resumes: once, for the one run that budget held.
        yield* term.type('r')
        const resumed = yield* frameMatching(frames, seen => shows(seen, '1 resumed'), 'the resume result')
        assert.include(resumed.text, 'budgets.resume')
        assert.include(resumed.text, '1 resumed · 0 released · 0 failed')
        assert.include(resumed.text, `resumed ${held.runId}`)
        yield* snapshot('budgets-resume-done', resumed)

        // Esc goes back to the screen (which reloads the statuses), Esc again closes it, then ctrl+q quits.
        yield* term.press('escape')
        yield* frameMatching(frames, onScreen, 'the screen after esc')
        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite, the budgets plugin and one real turn, then runs the TUI's real loop: about 3 s here.
    30_000,
  )
})
