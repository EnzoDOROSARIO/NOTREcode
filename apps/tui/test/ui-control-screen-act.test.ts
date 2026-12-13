import { assert, describe, it } from '@effect/vitest'
import goalsScreen from '@notrecode/goals/tui/goals'
import type { PairingMethod, PairingRequest } from '@notrecode/pairing/contracts'
import pairingScreen from '@notrecode/pairing/tui/pairing'
import type { Task } from '@notrecode/task-collab/contracts'
import tasksScreen from '@notrecode/task-collab/tui/tasks'
import type { UiCaller } from '@notrecode/ui-control'
import { Effect, Schema } from 'effect'
import { step } from '../src/app/loop.ts'
import { type Command, type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { TuiControl, TuiItems } from '../src/app/ui-control.ts'

/**
 * A screen's own keys as a command (golden rule 12): `tui.screen.act` names the open screen, the key one row answers and the
 * row itself, and lands in the same update a person's press reaches — so claim, verify, mute and revoke are reachable by a
 * driver without simulating keystrokes. The screens here are the real plugin ones, so the keys, their operations and the
 * confirmations are the ones a person presses.
 *
 * A key whose consequence is a person's decision — allowing a joiner, resuming a goal, verifying a task — is not open to a
 * paired agent asserting the second press: `tui.screen.act` refuses it with `authority`, and `tui.screen.confirm`
 * (authority `human`) is the command only a person at the terminal runs.
 *
 * The frame names the open screen's own keys, and the one waiting on its second press, so an act's input is read from the
 * snapshot rather than guessed from the terminal's pixels.
 */

const human: UiCaller = { _tag: 'human' }
const paired: UiCaller = { _tag: 'agent', name: 'tui-mcp' }

/** The screens are plugins': their modules load through the registry, as the first `/tasks`, `/pairing` and `/goals` do. */
const tasks = ScreenRegistry.remember(tasksScreen)
ScreenRegistry.remember(pairingScreen)
ScreenRegistry.remember(goalsScreen)

const task = (id: string, state: Task['state'], contributions: number): Task => ({
  id,
  title: `ship ${id}`,
  pool: [],
  verification: { _tag: 'Command', command: 'node --run check' },
  maxContributors: 2,
  doneWhen: 'review',
  state,
  publishedBy: { id: 'local', kind: 'human' },
  publishedAt: 0,
  completedAt: null,
  activeContributors: 0,
  contributions,
  lastVerification: null,
})

/** A screen open on the answer its load read, its rows read through the update the load's answer takes. */
const opened = (id: string, output: Schema.Json, extra?: Schema.Json): Model => {
  const model: Model = {
    ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
    overlay: {
      _tag: 'Screen',
      id,
      index: 0,
      rowKey: null,
      section: 0,
      rows: [],
      confirming: null,
      error: '',
      loading: true,
      query: { text: '', caret: 0 },
      filtering: false,
    },
  }
  const loaded: Msg =
    extra === undefined ? { _tag: 'ScreenLoaded', at: 0, id, query: '', output } : { _tag: 'ScreenLoaded', at: 0, id, query: '', output, extra }
  return step(model, loaded, []).model
}

/** One joiner reading out a code, and the method that asked: the rows `/pairing` lists before a person decides. */
const waiting: ReadonlyArray<PairingRequest> = [
  {
    id: 'req-1',
    offer: 'code-offer-1',
    method: 'code',
    name: 'Ada',
    code: 'K7QM-2XFD',
    did: null,
    createdAt: 1_700_000_000_000,
  },
]

const methods: ReadonlyArray<PairingMethod> = [{ id: 'code', label: 'Door code', presents: ['code'], needsOwnerDecision: true }]

/** A goal of this installation, as `goals.list` answers one: `u` resumes it, which is the person's own decision. */
const goal = {
  id: 'g1',
  threadId: 'thread-1',
  objective: 'ship the screen fix',
  phase: 'paused' as const,
  rounds: 2,
  maxRounds: 8,
  idleRounds: 0,
  blockReports: 0,
  reason: null,
  evidence: null,
}

/** The Tasks screen open on two published tasks. */
const boot = (): Model => opened('tasks', [task('b1', 'open', 2), task('b2', 'open', 1)])

/** The Pairing screen open on one joiner waiting, with the method that asked beside it. */
const pairing = (): Model => opened('pairing', [...waiting], [...methods])

/** The Goals screen open on one paused goal. */
const goals = (): Model => opened('goals', [goal])

/** The terminal with one action waiting on its second press, which is what the frame marks as armed. */
const armed = (model: Model, action: string, row: string): Model => {
  const overlay = model.overlay
  if (overlay._tag !== 'Screen') return model
  return { ...model, overlay: { ...overlay, confirming: { action, row } } }
}

/** A controller over one terminal, keeping every command its presses asked the runtime for. */
const controller = (start: Model = boot()) =>
  Effect.gen(function* () {
    let model = start
    const commands: Array<Command> = []
    const control = yield* TuiControl.make({
      model: () => model,
      commands: TuiControl.commands,
      dispatch: (messages: ReadonlyArray<Msg>) =>
        Effect.sync(() => {
          for (const message of messages) {
            const next = step(model, message, [])
            model = next.model
            commands.push(...next.commands)
          }
        }),
    })

    return { control, commands, model: () => model }
  })

/** The item the frame lists for one of a screen's rows. */
const rowOf = (model: Model, key: string) => TuiControl.snapshot(model, 0).items.find(item => item.list === `screen:${'tasks'}` && item.id === key)

describe('a screen key is a command', () => {
  it.effect('runs the action the key runs, on the row it names, and shows that row as the one it acted on', () =>
    Effect.gen(function* () {
      const terminal = yield* controller()
      const claimed = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'c', row: 'b2' }, paired)
      // One claim, on the row the call named: the same Message the `c` key sends, not a second path.
      assert.deepEqual(
        terminal.commands.map(command =>
          command._tag === 'ScreenAction' ? `${command._tag}:${command.operation}:${JSON.stringify(command.input)}` : command._tag,
        ),
        ['ScreenAction:tasks.claim:{"task":"b2"}'],
      )
      assert.equal(claimed.record.id, 'tui.screen.act')
      assert.equal(claimed.record.outcome, 'applied')
      assert.deepEqual(claimed.record.input, { screen: 'tasks', key: 'c', row: 'b2' })
      // The frame says which row the call acted on, so a driver reads back what it did instead of guessing.
      assert.isTrue(rowOf(terminal.model(), 'b2')?.selected)
      assert.isFalse(rowOf(terminal.model(), 'b1')?.selected)
    }),
  )

  it('lists the open screen’s own keys in the frame, so a driver reads what it may send instead of guessing', () => {
    const frame = TuiControl.snapshot(boot(), 0)
    assert.deepEqual(
      frame.items.filter(item => item.list === TuiItems.screenKeys).map(item => `${item.id}:${String(item.selected)}`),
      tasks.actions.map(action => `${action.key}:false`),
    )
  })

  it('marks the key a second press is waiting on, so a driver reads what it armed', () => {
    const frame = TuiControl.snapshot(armed(boot(), 'v', 'b1'), 0)
    assert.deepEqual(
      frame.items.filter(item => item.list === TuiItems.screenKeys && item.selected === true).map(item => item.id),
      ['v'],
    )
  })

  it.effect('refuses a key the open screen does not answer, naming the keys it does', () =>
    Effect.gen(function* () {
      const terminal = yield* controller()
      const refused = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'z', row: 'b1' }, human).pipe(Effect.flip)
      assert.equal(refused.code, 'precondition')
      assert.match(refused.message, /unknown key z/u)
      assert.match(refused.message, /c, v, r/u)
      assert.deepEqual(terminal.commands, [])
    }),
  )

  it.effect('refuses a row the open screen does not list, naming the rows it lists', () =>
    Effect.gen(function* () {
      const terminal = yield* controller()
      const refused = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'c', row: 'b9' }, human).pipe(Effect.flip)
      assert.equal(refused.code, 'precondition')
      assert.match(refused.message, /unknown row b9/u)
      assert.match(refused.message, /b1, b2/u)
      assert.deepEqual(terminal.commands, [])
    }),
  )

  it.effect('keeps the second press for a person: an agent is refused it with `confirm: true` or without', () =>
    Effect.gen(function* () {
      const terminal = yield* controller()
      // `v` verifies on a second press: both shapes an agent could send are the person's decision, so both are refused.
      const armed = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'v', row: 'b1' }, paired).pipe(Effect.flip)
      assert.equal(armed.code, 'authority')
      assert.match(armed.hint, /press `v` twice/u)
      assert.deepEqual(terminal.commands, [])
      const asserted = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'v', row: 'b1', confirm: true }, paired).pipe(Effect.flip)
      assert.equal(asserted.code, 'authority')
      assert.deepEqual(terminal.commands, [])
      const overlay = terminal.model().overlay
      assert.isTrue(overlay._tag === 'Screen' && overlay.confirming === null)
      // The person's own command: the same key, its second press, one revision.
      const verified = yield* terminal.control.run('tui.screen.confirm', { screen: 'tasks', key: 'v', row: 'b1' }, human)
      assert.deepEqual(
        terminal.commands.map(command => (command._tag === 'ScreenAction' ? command.operation : command._tag)),
        ['tasks.verify'],
      )
      assert.equal(verified.record.id, 'tui.screen.confirm')
      assert.equal(verified.record.outcome, 'applied')
    }),
  )

  it.effect('refuses a screen that is not the one open, and one that is not open at all', () =>
    Effect.gen(function* () {
      const terminal = yield* controller()
      const other = yield* terminal.control.run('tui.screen.act', { screen: 'health', key: 'c', row: 'b1' }, human).pipe(Effect.flip)
      assert.equal(other.code, 'precondition')
      assert.match(other.message, /tasks/u)
      const closed = yield* controller({ ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }) })
      const refused = yield* closed.control.run('tui.screen.act', { screen: 'tasks', key: 'c', row: 'b1' }, human).pipe(Effect.flip)
      assert.equal(refused.code, 'precondition')
      assert.match(refused.message, /tui\.screen\.act/u)
    }),
  )

  it.effect('leaves the frame alone but the log richer on every refusal', () =>
    Effect.gen(function* () {
      const terminal = yield* controller()
      const before = yield* terminal.control.snapshot()
      yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'z' }, human).pipe(Effect.exit)
      const after = yield* terminal.control.snapshot()
      assert.equal(after.revision, before.revision)
      const records = yield* terminal.control.records()
      assert.deepEqual(
        records.map(record => `${record.seq}:${record.outcome}:${record.refused}`),
        ['0:refused:precondition'],
      )
    }),
  )
})

describe('a person decides these on the terminal, not a paired agent', () => {
  it.effect('refuses a paired agent allowing a joiner, and runs it for the person who confirms', () =>
    Effect.gen(function* () {
      const terminal = yield* controller(pairing())
      // The match code on both screens is the consent: the agent may not answer it, and `confirm: true` decides nothing.
      const refused = yield* terminal.control
        .run('tui.screen.act', { screen: 'pairing', key: 'a', row: 'request:req-1', confirm: true }, paired)
        .pipe(Effect.flip)
      assert.equal(refused.code, 'authority')
      assert.equal(refused.command, 'tui.screen.act')
      assert.match(refused.hint, /press `a` twice/u)
      // Nothing reached the update: no decision left this terminal.
      assert.deepEqual(terminal.commands, [])
      const allowed = yield* terminal.control.run('tui.screen.confirm', { screen: 'pairing', key: 'a', row: 'request:req-1' }, human)
      assert.deepEqual(
        terminal.commands.map(command => (command._tag === 'ScreenAction' ? `${command.operation}:${JSON.stringify(command.input)}` : command._tag)),
        ['pairing.decide:{"request":"req-1","method":"code","allow":true,"confirm":true}'],
      )
      assert.equal(allowed.record.outcome, 'applied')
    }),
  )

  it.effect('refuses a paired agent resuming a goal, marked the person even though no press confirms it', () =>
    Effect.gen(function* () {
      const terminal = yield* controller(goals())
      const refused = yield* terminal.control.run('tui.screen.act', { screen: 'goals', key: 'u', row: 'g1' }, paired).pipe(Effect.flip)
      assert.equal(refused.code, 'authority')
      assert.match(refused.hint, /press `u`/u)
      assert.deepEqual(terminal.commands, [])
      const resumed = yield* terminal.control.run('tui.screen.confirm', { screen: 'goals', key: 'u', row: 'g1' }, human)
      assert.deepEqual(
        terminal.commands.map(command => (command._tag === 'ScreenAction' ? command.operation : command._tag)),
        ['goals.resume'],
      )
      assert.equal(resumed.record.outcome, 'applied')
    }),
  )

  it.effect('refuses `tui.screen.confirm` itself to an agent, so no second entry point opens the same keys', () =>
    Effect.gen(function* () {
      const terminal = yield* controller(pairing())
      const refused = yield* terminal.control.run('tui.screen.confirm', { screen: 'pairing', key: 'a', row: 'request:req-1' }, paired).pipe(Effect.flip)
      assert.equal(refused.code, 'authority')
      assert.equal(refused.command, 'tui.screen.confirm')
      assert.deepEqual(terminal.commands, [])
    }),
  )

  it.effect('keeps a read-only key open to an agent, because it decides nothing', () =>
    Effect.gen(function* () {
      const terminal = yield* controller(boot())
      const progress = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'r', row: 'b1' }, paired)
      assert.equal(progress.record.outcome, 'applied')
      const refreshed = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'r', row: 'b1' }, paired)
      assert.equal(refreshed.record.outcome, 'applied')
    }),
  )
})
