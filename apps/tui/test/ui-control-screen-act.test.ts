import { assert, describe, it } from '@effect/vitest'
import type { Task } from '@maocode/task-collab/contracts'
import tasksScreen from '@maocode/task-collab/tui/tasks'
import type { UiCaller } from '@maocode/ui-control'
import { Effect } from 'effect'
import { step } from '../src/app/loop.ts'
import { type Command, type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { TuiControl } from '../src/app/ui-control.ts'

/**
 * A screen's own keys as a command (golden rule 12): `tui.screen.act` names the open screen, the key one row answers and the
 * row itself, and lands in the same update a person's press reaches — so claim, verify, mute and revoke are reachable by a
 * driver without simulating keystrokes. The screen here is the real Tasks screen, so the keys, their operations and the
 * confirmations are the ones a person presses.
 */

const human: UiCaller = { _tag: 'human' }
const paired: UiCaller = { _tag: 'agent', name: 'tui-mcp' }

/** The tasks screen is a plugin's: its module loads through the registry, as the first `/tasks` does. */
ScreenRegistry.remember(tasksScreen)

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

/** The Tasks screen open on two published tasks, its rows read through the update the load's answer takes. */
const boot = (): Model => {
  const opened: Model = {
    ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
    overlay: {
      _tag: 'Screen',
      id: 'tasks',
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
  return step(opened, { _tag: 'ScreenLoaded', id: 'tasks', query: '', output: [task('b1', 'open', 2), task('b2', 'open', 1)] }, []).model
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

  it.effect('takes the second press as `confirm: true`, and changes nothing without it', () =>
    Effect.gen(function* () {
      const terminal = yield* controller()
      // `v` verifies on a second press: the first only asks, so a call that does not state the confirmation runs nothing.
      const armed = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'v', row: 'b1' }, paired).pipe(Effect.flip)
      assert.equal(armed.code, 'precondition')
      assert.match(armed.message, /confirm: true/u)
      assert.deepEqual(terminal.commands, [])
      const overlay = terminal.model().overlay
      assert.isTrue(overlay._tag === 'Screen' && overlay.confirming === null)
      const verified = yield* terminal.control.run('tui.screen.act', { screen: 'tasks', key: 'v', row: 'b1', confirm: true }, paired)
      assert.deepEqual(
        terminal.commands.map(command => (command._tag === 'ScreenAction' ? command.operation : command._tag)),
        ['tasks.verify'],
      )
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
