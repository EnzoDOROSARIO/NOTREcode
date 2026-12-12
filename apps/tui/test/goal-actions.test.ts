import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Goal, goalsCreate, goalsGet, goalsPause } from '@notrecode/goals/contracts'
import { localConnection } from '@notrecode/sdk'
import type { Message, Thread } from '@notrecode/threads/contracts'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runCommand } from '../src/app/commands.ts'
import { Lists } from '../src/app/lists.ts'
import { step } from '../src/app/loop.ts'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { Slash } from '../src/app/slash.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { runTui } from '../src/runtime.ts'
import { Canvas } from '../src/render/screen.ts'
import { makeFrames, makeRawDriver, makeTestTerminal, scratchHome } from './harness.ts'

/**
 * Pausing and resuming the open thread's goal from the terminal: `/goal pause` and `/goal resume` (and the palette rows
 * `goal.pause` / `goal.resume`) are typed commands that call `goals.pause` / `goals.resume` for the open thread, and the
 * status line's goal chip draws the phase the operation answered with. Completing it is a person's word, not the
 * terminal's: `/goal complete <evidence>` (and the `goal.complete` row) calls `goals.complete` with the evidence that
 * person typed, and never fills it in.
 */

const human = { id: 'local', kind: 'human' as const, installation: null }

const thread = (id: string, title: string, updatedAt: number): Thread => ({
  id,
  title,
  project: null,
  createdBy: human,
  createdAt: 0,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const message = (seq: number, text: string): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text }],
  author: human,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const goal = (phase: Goal['phase'], change: Partial<Goal> = {}): Goal => ({
  id: 'g1',
  threadId: 't1',
  objective: 'Make the watcher test deterministic',
  phase,
  revision: 1,
  rounds: 2,
  maxRounds: 5,
  idleRounds: 0,
  blockReports: 0,
  reason: null,
  evidence: null,
  triggerId: 'tr1',
  budgetId: null,
  owner: 'local',
  createdBy: 'local',
  createdAt: 0,
  updatedAt: 0,
  ...change,
})

const base = (change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread('t1', 'Fix the flaky watcher test', 5), thread('t2', 'Port the inbox to the TUI', 4)],
  selected: 't1',
  messages: [message(1, 'Why does the watcher test flake?')],
  tools: [],
  goal: goal('active'),
  ...change,
})

/** The words a person types to prove a goal done; `goals.complete` wants 12 characters at least. */
const evidence = 'the watcher test passed 20 runs in a row'

const statusLine = (model: Model): string => Canvas.toPlainText(view(model, darkTheme).screen).split('\n').at(-1) ?? ''

const keys = (model: Model): ReadonlyArray<string> => Lists.palette(model, '').map(row => row.key)

describe('goal pause and resume', () => {
  it('`/goal pause` on an active goal runs goals.pause for the open thread; `/goal resume` runs goals.resume', () => {
    const active = makeRawDriver(base())
    active.bytes('/goal pause\r')
    assert.deepStrictEqual(active.commands, [{ _tag: 'PauseGoal', thread: 't1' }])
    assert.strictEqual(active.model.composer.text, '', 'the typed command leaves the composer empty')

    const paused = makeRawDriver(base({ goal: goal('paused') }))
    paused.bytes('/goal resume\r')
    assert.deepStrictEqual(paused.commands, [{ _tag: 'ResumeGoal', thread: 't1' }])
  })

  it('a phase that cannot take the action answers with the next step instead of calling the operation', () => {
    const paused = makeRawDriver(base({ goal: goal('paused') }))
    paused.bytes('/goal pause\r')
    assert.deepStrictEqual(paused.commands, [], 'a paused goal does not pause again')
    assert.include(paused.model.notice, 'paused')
    assert.include(paused.model.notice, '/goal resume', 'the notice names the command that applies')

    const bare = makeRawDriver(base())
    bare.bytes('/goal \r')
    assert.deepStrictEqual(bare.commands, [])
    assert.include(bare.model.notice, '/goal pause', 'the bare command names both verbs')

    const noGoal = makeRawDriver(base({ goal: null }))
    noGoal.bytes('/goal pause\r')
    assert.deepStrictEqual(noGoal.commands, [])
    assert.include(noGoal.model.notice, 'no goal')
  })

  it('the palette offers the row that applies now: goal.pause for an active goal, goal.resume for a paused one', () => {
    assert.include(keys(base()), 'goal.pause')
    assert.notInclude(keys(base()), 'goal.resume')
    assert.include(keys(base({ goal: goal('paused') })), 'goal.resume')
    assert.notInclude(keys(base({ goal: goal('paused') })), 'goal.pause')
    for (const phase of ['blocked', 'complete'] as const) {
      assert.notInclude(keys(base({ goal: goal(phase) })), 'goal.pause')
      assert.notInclude(keys(base({ goal: goal(phase) })), 'goal.resume')
    }
  })

  it('a palette row runs the same typed command the slash command does', () => {
    const tui = makeRawDriver(base())
    tui.bytes('\u0010')
    assert.strictEqual(tui.model.overlay._tag, 'Palette')
    tui.bytes('pause the goal')
    tui.bytes('\r')
    assert.deepStrictEqual(tui.commands, [{ _tag: 'PauseGoal', thread: 't1' }])
  })

  it('the chip draws the phase the operation answered with, and only for the open thread', () => {
    const tui = makeRawDriver(base({ width: 120 }))
    assert.include(statusLine(tui.model), ' goal 2/5 ')
    tui.send({ _tag: 'GoalSet', thread: 't1', goal: goal('paused') })
    assert.include(statusLine(tui.model), ' goal 2/5 paused ')
    tui.send({ _tag: 'GoalSet', thread: 't2', goal: goal('active', { threadId: 't2' }) })
    assert.include(statusLine(tui.model), ' goal 2/5 paused ', 'another thread’s goal never lands on this chip')
  })

  it.layer(NodeServices.layer)(it => {
    it.effect(
      'against a real kernel, `/goal pause` and `/goal resume` call the goal operations for the open thread and the chip follows',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'], offlineModel: true })
          yield* Effect.addFinalizer(() => connection.close)
          const opened = yield* connection.invoke(threadsCreate, { title: 'Fix the flaky watcher test' })
          // `start: false`: the goal exists and stays active, with no round to run before the person pauses it here.
          yield* connection.invoke(goalsCreate, { threadId: opened.id, objective: 'Make the watcher test deterministic', start: false })

          // Wide enough that the status line keeps the goal chip beside the notice that answers the command.
          const term = yield* makeTestTerminal({ columns: 140, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          // The sidebar truncates the title, so the wait names the part it draws.
          yield* frames.until(seen => seen.model.connection === 'ready' && seen.text.includes('Fix the flaky watch'))

          // The sidebar's row is the first pane Tab reaches; Enter opens the thread, whose goal loads with it.
          yield* term.press('shift+tab', 'shift+tab', 'return')
          yield* frames.until(seen => seen.model.selected === opened.id && seen.model.goal !== null)

          yield* term.type('/goal pause')
          yield* term.press('return')
          const paused = yield* frames.until(seen => seen.model.goal?.phase === 'paused')
          // The default goal is 20 rounds (`goals.defaultMaxRounds`), and it has run none of them yet.
          assert.include(paused.text, ' goal 0/20 paused ')
          assert.strictEqual(paused.model.notice, 'goal paused')
          const stored = yield* connection.invoke(goalsGet, { threadId: opened.id })
          assert.strictEqual(stored.goal?.phase, 'paused', 'the kernel holds the pause the typed command asked for')
          assert.include(
            stored.events.map(event => event.kind),
            'paused',
          )

          yield* term.type('/goal resume')
          yield* term.press('return')
          const resumed = yield* frames.until(seen => seen.model.goal?.phase === 'active')
          // Resuming starts its next round, so the chip's numbers move; what it must no longer say is `paused`.
          assert.notInclude(resumed.text, 'goal 0/20 paused')
          assert.strictEqual(resumed.model.notice, 'goal active')
          const reopened = yield* connection.invoke(goalsGet, { threadId: opened.id })
          assert.strictEqual(reopened.goal?.phase, 'active', 'the kernel holds the resume the typed command asked for')
          assert.include(
            reopened.events.map(event => event.kind),
            'resumed',
          )
        }).pipe(Effect.scoped),
      // Boots a local runtime with SQLite and the goals plugin: ~1.5 s here, more on a loaded worker.
      20_000,
    )
  })
})

describe('goal complete', () => {
  it('`/goal complete <evidence>` runs goals.complete for the open thread with the evidence the person typed', () => {
    const active = makeRawDriver(base())
    active.bytes(`/goal complete ${evidence}\r`)
    assert.deepStrictEqual(active.commands, [{ _tag: 'CompleteGoal', thread: 't1', evidence }])
    assert.strictEqual(active.model.composer.text, '', 'the typed command leaves the composer empty')
  })

  it('a completion with no evidence calls nothing and asks for the words that prove it', () => {
    const bare = makeRawDriver(base())
    bare.bytes('/goal complete\r')
    assert.deepStrictEqual(bare.commands, [], 'the terminal never completes a goal on its own word')
    assert.include(bare.model.notice, '/goal complete <evidence>', 'the notice names the command and its argument')
    assert.strictEqual(bare.model.composer.text, '')

    const terse = makeRawDriver(base())
    terse.bytes('/goal complete ok\r')
    assert.deepStrictEqual(terse.commands, [], 'a word that proves nothing is not evidence')
    assert.include(terse.model.notice, '/goal complete <evidence>')
  })

  it('a complete goal takes no second completion, and a thread with no goal names how to make one', () => {
    const done = makeRawDriver(base({ goal: goal('complete', { evidence }) }))
    done.bytes(`/goal complete ${evidence}\r`)
    assert.deepStrictEqual(done.commands, [])
    assert.include(done.model.notice, 'already complete')

    const none = makeRawDriver(base({ goal: null }))
    none.bytes(`/goal complete ${evidence}\r`)
    assert.deepStrictEqual(none.commands, [])
    assert.include(none.model.notice, 'no goal')
    assert.include(none.model.notice, 'notre goals create', 'the notice names the command that creates one')
  })

  it('the palette offers goal.complete while work is left, and takes the evidence the person types', () => {
    for (const phase of ['active', 'paused', 'blocked'] as const) assert.include(keys(base({ goal: goal(phase) })), 'goal.complete')
    assert.notInclude(keys(base({ goal: goal('complete') })), 'goal.complete', 'a complete goal has nothing left to complete')
    assert.notInclude(keys(base({ goal: null })), 'goal.complete')

    const tui = makeRawDriver(base())
    tui.bytes('\u0010')
    tui.bytes('complete the goal')
    tui.bytes('\r')
    assert.deepStrictEqual(tui.commands, [], 'the row never completes with an evidence it invented')
    assert.strictEqual(tui.model.composer.text, '/goal complete ', 'the row leaves the words to the person')
    assert.include(tui.model.notice, 'evidence')

    tui.bytes(`${evidence}\r`)
    assert.deepStrictEqual(tui.commands, [{ _tag: 'CompleteGoal', thread: 't1', evidence }])
  })

  it.layer(NodeServices.layer)(it => {
    it.effect(
      'against a real kernel, `/goal complete <evidence>` completes the open thread’s goal with the words typed and the chip follows',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'], offlineModel: true })
          yield* Effect.addFinalizer(() => connection.close)
          const opened = yield* connection.invoke(threadsCreate, { title: 'Fix the flaky watcher test' })
          // `start: false`: the goal exists and stays active, with no round running while the person completes it here.
          yield* connection.invoke(goalsCreate, { threadId: opened.id, objective: 'Make the watcher test deterministic', start: false })

          // Wide enough that the status line keeps the goal chip beside the notice that answers the command.
          const term = yield* makeTestTerminal({ columns: 140, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          yield* frames.until(seen => seen.model.connection === 'ready' && seen.text.includes('Fix the flaky watcher'))
          yield* term.press('shift+tab', 'shift+tab', 'return')
          yield* frames.until(seen => seen.model.selected === opened.id && seen.model.goal !== null)

          yield* term.type(`/goal complete ${evidence}`)
          yield* term.press('return')
          const completed = yield* frames.until(seen => seen.model.goal?.phase === 'complete')
          // The default goal is 20 rounds (`goals.defaultMaxRounds`), and it has run none of them yet.
          assert.include(completed.text, ' goal 0/20 complete ')
          assert.strictEqual(completed.model.notice, 'goal complete')
          const stored = yield* connection.invoke(goalsGet, { threadId: opened.id })
          assert.strictEqual(stored.goal?.phase, 'complete', 'the kernel holds the completion the typed command asked for')
          assert.strictEqual(stored.goal?.evidence, evidence, 'the evidence is the person’s words, not the terminal’s')
          assert.include(
            stored.events.map(event => event.kind),
            'completed',
          )
        }).pipe(Effect.scoped),
      // Boots a local runtime with SQLite and the goals plugin: ~1.5 s here, more on a loaded worker.
      20_000,
    )
  })
})

/**
 * A goal write the kernel refuses — the goal is no longer in a phase that takes it, or a guard denies the call — is a
 * banner with the recovery hint. It is never the whole feature going away: `/goal`, the palette rows and the chip stay,
 * and only a goal plugin the connection cannot resolve hides them.
 */
describe('a refused goal write', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'answers with a banner, leaving the chip and the goals feature in place',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'], offlineModel: true })
          yield* Effect.addFinalizer(() => connection.close)
          const opened = yield* connection.invoke(threadsCreate, { title: 'Fix the flaky watcher test' })
          yield* connection.invoke(goalsCreate, { threadId: opened.id, objective: 'Make the watcher test deterministic', start: false })
          const paused = yield* connection.invoke(goalsPause, { threadId: opened.id })
          assert.strictEqual(paused.phase, 'paused')

          // A second pause is the refusal: the goal is already paused.
          const messages: Array<Msg> = []
          yield* runCommand(connection, { _tag: 'PauseGoal', thread: opened.id }, msg => Effect.sync(() => void messages.push(msg)))
          const refused = messages[0]
          assert.strictEqual(messages.length, 1, 'one answer, no retry')
          assert.strictEqual(refused?._tag, 'Failed', 'a refusal is a banner, never Unavailable')
          assert.include(refused?._tag === 'Failed' ? refused.message : '', 'paused', 'the banner repeats what the kernel answered')

          // Wide enough that the status line keeps the goal chip beside the banner that answers the command.
          const after = step(base({ width: 140, selected: opened.id, goal: paused }), refused ?? { _tag: 'Notice', text: '' }, []).model
          assert.notInclude(after.unavailable, 'goals', 'a refused write never marks the feature unavailable')
          assert.include(statusLine(after), 'goal 0/20 paused', 'the chip still draws the goal the kernel holds')
          assert.include(keys(after), 'goal.resume', 'the palette still offers the row that applies')
          assert.include(
            Slash.rows({ ...after, composer: { text: '/', caret: 1 } }).map(row => row.name),
            'goal',
            '`/goal` stays offered',
          )
        }).pipe(Effect.scoped),
      // Boots a local runtime with SQLite and the goals plugin: ~1.5 s here, more on a loaded worker.
      20_000,
    )
  })
})
