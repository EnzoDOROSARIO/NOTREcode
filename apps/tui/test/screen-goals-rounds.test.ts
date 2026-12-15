import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { type Goal, type GoalEvent, GoalPhase } from '@notrecode/goals/contracts'
import goalsScreen from '@notrecode/goals/tui/goals'
import { localConnection } from '@notrecode/sdk'
import type { Thread } from '@notrecode/threads/contracts'
import { Effect, Fiber, Option, Ref, Schema, Stream, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The rounds of a goal (X27, the terminal twin of X21): `/goals` lists the installation's goals, and `i` on the picked one
 * reads it in full — what each round did, when it ran, why the goal went on, and why it stopped, with the stall advice on
 * its own line when a judge deferred a pause. `p` and `u` stay, and a goal whose history is empty still says so.
 *
 * Enter keeps opening the thread a goal works on: `open` is the TUI's Enter key on a screen (`apps/tui/src/app/update.ts`),
 * it wins over an action on the same key, and both the footer and the recorded frames of `/goals` are read by
 * `screen-goals.test.ts`. The goal's own detail therefore stays on `i`, which is where it already was.
 */

const at = (hour: number, minute: number): number => Date.UTC(2026, 10, 30, hour, minute)

/** A goal of one thread; the screen reads a subset of what `goals.get` answers. */
const goal = (change: Partial<Goal>): Goal => ({
  id: 'goal-rounds-0123',
  threadId: 'thread-rounds-0123',
  objective: 'Ship the rounds view',
  phase: 'active',
  revision: 7,
  rounds: 0,
  maxRounds: 3,
  idleRounds: 0,
  blockReports: 0,
  reason: null,
  evidence: null,
  triggerId: 'goal-rounds-0123',
  budgetId: null,
  owner: 'local',
  createdBy: 'local',
  createdAt: at(4, 10),
  updatedAt: at(4, 16),
  ...change,
})

const event = (seq: number, minute: number, change: Partial<GoalEvent>): GoalEvent => ({
  seq,
  at: at(4, minute),
  kind: 'created',
  by: 'local',
  detail: 'Ship the rounds view',
  ...change,
})

/** What `/goals` shows when `i` is pressed on the row: the goal's own detail, `goals.get`'s answer as the action formats it. */
const shown = (answer: Schema.Json): string => {
  const action = goalsScreen.actions.find(entry => entry.key === 'i')
  if (action?.format === undefined) throw new Error('the goals screen reads one goal with i')
  return action.format(answer)
}

/** A goal that ran three rounds, produced nothing new after the first, carried on, then ran out of rounds. */
const threeRounds = [
  event(1, 10, { kind: 'created', by: 'local', detail: 'Ship the rounds view' }),
  event(2, 11, { kind: 'round', by: 'goal-continue', detail: 'round 1/3 → turn b7c1d2e3' }),
  event(3, 12, { kind: 'round', by: 'goal-continue', detail: 'round 2/3 → turn c8d2e3f4' }),
  event(4, 13, { kind: 'idle', by: 'goal-continue', detail: 'round 2 produced nothing new (1/3)' }),
  event(5, 14, { kind: 'round', by: 'goal-continue', detail: 'round 3/3 → turn d9e3f4a5' }),
  event(6, 15, {
    kind: 'idle',
    by: 'goal-continue',
    detail: 'round 3 produced nothing new (2/3); the stall advice deferred the pause: the round still moved the budget tests forward',
  }),
  event(7, 16, { kind: 'blocked', by: 'goal-continue', detail: 'round-limit: all 3 rounds ran without the goal complete' }),
]

describe('the rounds of a goal', () => {
  it('reads one row per round: when it ran, how it ended, why the goal went on and why it stopped', () => {
    const text = shown({
      goal: goal({ phase: 'blocked', rounds: 3, idleRounds: 2, reason: { code: 'round-limit', message: 'all 3 rounds ran without the goal complete' } }),
      events: threeRounds,
    })
    assert.strictEqual(
      text,
      [
        '! Ship the rounds view',
        'blocked · round 3/3 · 2 idle',
        'round-limit: all 3 rounds ran without the goal complete',
        'thread thread-rounds-0123',
        '',
        'created · local · Ship the rounds view',
        'round 1 · 2026-11-30 04:11 · started',
        'round 2 · 2026-11-30 04:12 · started · produced nothing new (1/3)',
        'round 3 · 2026-11-30 04:14 · started · produced nothing new (2/3)',
        'round 3 · stall advice · the round still moved the budget tests forward',
        'blocked · goal-continue · round-limit: all 3 rounds ran without the goal complete',
      ].join('\n'),
      'a goal that ran three rounds lists three of them, each with the time it started and the round it produced nothing new in',
    )
  })

  it('keeps the empty states: a goal with no history, and one that is gone', () => {
    assert.include(shown({ goal: goal({}), events: [] }), '\n\nno history yet', 'a goal that only just started says it has no history yet')
    assert.include(
      shown({ goal: null, events: [] }),
      'this goal is gone: it was removed with its thread.',
      'a goal removed with its thread names the command that lists the ones left',
    )
  })
})

/**
 * The frames: a real goal of the installation runs three rounds of the scripted model, produces nothing new each time and
 * blocks on its round limit. `i` on its row then lists the three rounds in the terminal, one line each.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

/** The connection the TUI really drives, plus the operations it asked for: what "pressed once" means for a key. */
const recorded = (calls: Ref.Ref<ReadonlyArray<Call>>, connection: ReturnType<typeof localConnection>) => ({
  ...connection,
  invokeEncoded: (operation: string, input: Schema.Json) =>
    connection.invokeEncoded(operation, input).pipe(Effect.tap(() => Ref.update(calls, all => [...all, { operation, input }]))),
})

/** What `goals.watch` answers: the goal of the thread, and how far it ran. */
const Watched = Schema.Struct({ goal: Schema.NullOr(Schema.Struct({ phase: GoalPhase, rounds: Schema.Int })) })

type WatchedAnswer = Schema.Schema.Type<typeof Watched>

/** An answer whose goal exists and stopped: the narrow shape the wait below reads the round count from. */
type StoppedAnswer = WatchedAnswer & { readonly goal: NonNullable<WatchedAnswer['goal']> }

/** Goal and thread ids are minted per run, and so are the times a round ran: the snapshot keeps the frame's shape. */
const clean = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/[0-9a-f]{8}/gu, '<id>')
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/gu, '<when>')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'goals' && settled(seen)
const rowsOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.length : 0)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The inbox off keeps the sidebar to the threads this test makes; the goals plugin is on by default in every profile. */
// A goal's rounds run as automation: the loop's own agent names the model they run on.
const config = { plugins: { builtin: { inbox: { enabled: false }, 'agent-loop': { config: { agents: [{ id: 'default', model: 'scripted/default' }] } } } } }

/** Every round of this goal asked the scripted model the same question and got the same answer: round 1 is new, 2 and 3 repeat it. */
const sameAnswer = [{ text: ['still thinking about it'] }, { text: ['still thinking about it'] }, { text: ['still thinking about it'] }]

describe('the rounds of a goal a person picks', () => {
  live(
    'lists the three rounds the goal ran, when each started and why it stopped',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const connection = recorded(calls, localConnection({ home, project: null, capabilities: ['models', 'agent-loop'], scripted: sameAnswer }))
        yield* Effect.addFinalizer(() => connection.close)
        // The trigger supervisor `notre serve` keeps open: a goal's next round starts when a turn of its thread ends, and
        // nothing schedules it while `triggers.run` has no subscriber.
        const supervision = yield* connection.streamEncoded('triggers.run', {}).pipe(Stream.runDrain, Effect.forkScoped)

        // SAFETY: `threads.create` answers the `Thread` it made; this test reads its id.
        const thread = (yield* connection.invokeEncoded('threads.create', { title: 'Ship the rounds view' })) as Thread
        // Three rounds of the same answer: rounds 2 and 3 produce nothing new, and the third ends the goal on its round limit.
        yield* connection.invokeEncoded('goals.create', { threadId: thread.id, objective: 'Ship the rounds view', maxRounds: 3 })
        const stopped = yield* connection.streamEncoded('goals.watch', { threadId: thread.id }).pipe(
          Stream.mapEffect(answer => Schema.decodeUnknownEffect(Watched)(answer)),
          Stream.filter((watched): watched is StoppedAnswer => watched.goal !== null && watched.goal.phase === 'blocked'),
          Stream.map(watched => watched.goal),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        )
        assert.deepStrictEqual([stopped.phase, stopped.rounds], ['blocked', 3], 'the goal ran three rounds and stopped on its round limit')

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.model.selected === null, 'the ready runtime')

        // `/goals`, then the one goal: it sits in the blocked section on the round limit it ran out of.
        yield* term.type('/goals')
        yield* frameMatching(frames, seen => seen.text.includes('/goals') && seen.model.focus === 'composer' && settled(seen), 'the slash row')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, seen => inScreen(seen) && rowsOf(seen) === 1, 'the goal row')
        assert.include(opened.text, 'Goals · blocked · 1')
        assert.include(opened.text, 'blocked · 3/3 · 2 idle · round-limit')
        yield* snapshot('goals-rounds-row', opened)

        // `i` reads the goal in full: three round rows, then why it stopped.
        yield* term.type('i')
        const rounds = yield* frameMatching(frames, seen => shows(seen, 'round 3 · '), 'the goal rounds')
        assert.include(rounds.text, 'blocked · round 3/3 · 2 idle')
        assert.include(rounds.text, 'round 1 · ', 'the first round it ran')
        assert.include(rounds.text, 'round 2 · ', 'the second round it ran')
        assert.include(rounds.text, 'round 3 · ', 'the third round it ran')
        assert.include(rounds.text, 'produced nothing new (1/3)', 'the round that repeated the one before it says so')
        assert.include(rounds.text, 'round-limit: all 3 rounds ran without the goal complete', 'and why the goal stopped')
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).filter(call => call.operation === 'goals.get').length,
          1,
          'i read the goal once: p and u stay the only keys that change it',
        )
        yield* snapshot('goals-rounds', rounds)

        // Esc closes the goal's detail and then the screen; a key pressed over an overlay reaches no global binding.
        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
        // The supervisor stops before the runtime is disposed: a subscription still open holds the connection closed.
        yield* Fiber.interrupt(supervision)
      }),
    // Boots a runtime with SQLite, runs three goal rounds on the scripted model and draws the TUI: about 8 s here.
    60_000,
  )
})
