import * as NodeServices from '@effect/platform-node/NodeServices'
import { localConnection } from '@notrecode/sdk'
import { Policies } from '@notrecode/tui-mcp/policy'
import { assert, describe, it } from '@effect/vitest'
import budgetsScreen from '@notrecode/budgets/tui/budgets'
import type { ScreenSpec } from '@notrecode/cli-plugin/tui'
import type { UiCaller } from '@notrecode/ui-control'
import { Effect, Schema } from 'effect'
import { step } from '../src/app/loop.ts'
import { type Command, type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { contributedScreens } from '../src/app/screens.gen.ts'
import { TuiControl } from '../src/app/ui-control.ts'
import { scratchHome } from './harness.ts'

/**
 * Every screen key whose operation is a person's decision says so, and the driver that is not the person is refused it.
 *
 * `tui.screen.act` refuses a key that carries `confirm: true` or the screen's own `human: true` mark, and nothing else:
 * a key one of those misses runs from a paired agent's call as the person, because the press lands on the person's TUI
 * connection and the server's guard sees a human caller. So the mark has to be on the declaration, and this guard is
 * what keeps it there: every registered screen — the shell’s and every plugin’s `notrecode.tui` row — is loaded and
 * every action that runs a decision has to be marked. `/budgets` `u` is the case that showed the hole: it resumes the
 * runs a spent budget holds in one press, and the server's `budgets.resume` guard only ever sees the press' caller.
 */

const decisionRows = Schema.Struct({ operations: Schema.Array(Schema.Struct({ id: Schema.String, approval: Schema.Boolean })) })

const decisions = Effect.gen(function* () {
  const home = yield* scratchHome({})
  const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'] })
  yield* Effect.addFinalizer(() => connection.close)
  const result = yield* connection.invokeEncoded('operations.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(decisionRows)))

  return new Set([
    ...result.operations.filter(operation => operation.approval).map(operation => operation.id),
    ...Policies.consentDecisions,
    'goals.resume',
    'goals.complete',
    'budgets.set',
    'budgets.remove',
    'budgets.override',
    'budgets.resume',
    'compositions.reject',
  ])
})

/** Every registered screen's spec: the shell's own, and each plugin's module loaded as its first `/slash` would. */
const everyScreen = (): Effect.Effect<ReadonlyArray<ScreenSpec>> =>
  Effect.promise(async () => [...ScreenRegistry.core, ...(await Promise.all(contributedScreens.map(screen => screen.load())))])

const human: UiCaller = { _tag: 'human' }
const paired: UiCaller = { _tag: 'agent', name: 'tui-mcp' }

ScreenRegistry.remember(budgetsScreen)

/** The budget the test declares, spent to its last call, holding the one run it stopped. */
const status = {
  id: 'calls-cap',
  scope: 'installation',
  metric: 'calls' as const,
  window: 'total',
  subject: null,
  spent: 1,
  limit: 1,
  remaining: 0,
  percent: 100,
  state: 'exhausted' as const,
  held: [{ runId: 'held-by-calls-cap', mode: 'paused' as const, reason: 'the calls budget reached its limit', at: 0 }],
  overrides: 0,
}

/** A screen open on the answer its load read, its rows read through the update the load's answer takes. */
const opened = (id: string, output: Schema.Json): Model => {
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
  return step(model, { _tag: 'ScreenLoaded', at: 0, id, query: '', output }, []).model
}

/** A controller over one terminal, keeping every command its presses asked the runtime for. */
const controller = (start: Model) =>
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

    return { control, commands }
  })

/** The operations the test's presses reached, in the order the update asked for them. */
const operations = (commands: ReadonlyArray<Command>) =>
  commands.map(command => (command._tag === 'ScreenAction' ? `${command.operation}:${JSON.stringify(command.input)}` : command._tag))

describe("a screen key that decides is marked as a person's", () => {
  it.live("the registry's decisions include sign-in approval and answering a question", () =>
    Effect.gen(function* () {
      const ids = yield* decisions
      assert.isTrue(ids.has('web.approveAccess'))
      assert.isTrue(ids.has('questions.answer'))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('marks every action that runs a decision `confirm: true` or `human: true`', () =>
    Effect.gen(function* () {
      const ids = yield* decisions
      const specs = yield* everyScreen()
      assert.isAbove(specs.length, 40, 'the guard reads every registered screen, the shell’s and every plugin’s')
      const unmarked = specs
        .flatMap(spec => spec.actions.map(action => ({ spec, action })))
        .filter(({ action }) => ids.has(action.operation) && !action.confirm && action.human !== true)
        .map(({ spec, action }) => `${spec.id} ${action.key} ${action.operation}`)
      assert.deepEqual(
        unmarked,
        [],
        'An action that runs a person’s decision must say so, or `tui.screen.act` runs it from a paired agent’s call as if the person pressed it: mark it `confirm: true` (the key asks, then runs) or `human: true` (one press, still the person’s).',
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a paired agent releasing a spent budget’s held run, and releases it for the person', () =>
    Effect.gen(function* () {
      const terminal = yield* controller(opened('budgets', [status]))
      // `u` resumes what the budget holds in one press, so nothing about the key itself stops an agent: the mark does.
      const refused = yield* terminal.control
        .run('tui.screen.act', { screen: 'budgets', key: 'u', row: 'calls-cap#held-by-calls-cap' }, paired)
        .pipe(Effect.flip)
      assert.equal(refused.code, 'authority')
      assert.equal(refused.command, 'tui.screen.act')
      assert.match(refused.hint, /press `u`/u)
      // Nothing reached the update: no `budgets.resume` left this terminal on the agent's call.
      assert.deepEqual(terminal.commands, [])
      // The person's own command runs the same key: resuming the budget the held row belongs to.
      const resumed = yield* terminal.control.run('tui.screen.confirm', { screen: 'budgets', key: 'u', row: 'calls-cap#held-by-calls-cap' }, human)
      assert.deepEqual(operations(terminal.commands), ['budgets.resume:{"id":"calls-cap"}'])
      assert.equal(resumed.record.outcome, 'applied')
    }),
  )

  it.effect('keeps the confirmed `r` beside it, and the keys that decide nothing open to an agent', () =>
    Effect.gen(function* () {
      const terminal = yield* controller(opened('budgets', [status]))
      // `r` asks and then runs: an agent is refused it whether or not it asserts the second press.
      const armed = yield* terminal.control.run('tui.screen.act', { screen: 'budgets', key: 'r', row: 'calls-cap' }, paired).pipe(Effect.flip)
      assert.equal(armed.code, 'authority')
      assert.match(armed.hint, /press `r` twice/u)
      assert.deepEqual(terminal.commands, [])
      // `goals.pause` stops the agent's own work: the mark is for a person's decision, so that key stays callable.
      const goals = (yield* everyScreen()).find(spec => spec.id === 'goals')
      assert.isDefined(goals, 'the goals plugin declares its screen')
      const pause = goals?.actions.find(action => action.operation === 'goals.pause')
      assert.isDefined(pause, '`p` pauses a goal from the goals screen')
      assert.isFalse(pause?.confirm ?? true, 'pausing is not a decision a person takes')
      assert.isNotTrue(pause?.human ?? false)
    }),
  )
})
