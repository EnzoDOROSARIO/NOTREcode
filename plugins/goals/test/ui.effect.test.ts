import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@notrecode/runtime-contracts/ui'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ScriptedTurn } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { SelectField, SelectFieldEvents } from '@notrecode/web-plugin/select-field'
import { Effect, FileSystem } from 'effect'
import type { Goal, GoalEvent } from '../src/contracts.ts'
import { CreateGoal, GoalsMessage, GoalsNoDeps, LoadGoals, LoadThreads, OpenGoal } from '../src/ui/goals.ts'
import { session } from './harness.ts'

/**
 * The Goals panel (`plans/work/plugin-ui.md` §7, row `goals`): the goals plugin declares a panel kind, an Effect UI
 * island, so the palette opens the goals of this installation without the page paying for the panel's code until it is
 * drawn. The scene tests in this file drive the component itself.
 */

/** Every turn says nothing: this file reads the plugin's contributions, it runs no goal round. */
const idle = (_request: ModelRequest): ScriptedTurn => ({ text: ['idle'] })

describe('Goals panel', () => {
  it.live('the goals plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const home = yield* Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.makeTempDirectoryScoped({ prefix: 'notrecode-goals-ui-' }))
      yield* session({
        home,
        script: idle,
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          const entries = yield* kernel.invoke(uiContributions, {})
          const panels = entries.flatMap(entry => (entry._tag === 'PanelKind' && entry.plugin === 'goals' ? [entry] : []))
          assert.deepStrictEqual(
            panels.map(panel => [panel.id, panel.title, panel.source._tag, panel.source._tag === 'Island' ? panel.source.module : panel.source._tag]),
            [['goals', 'Goals', 'Island', '@notrecode/goals/ui/goals']],
          )
        }),
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

/** One goal as `goals.list` answers it: every field, so a row draws from the contract and not from a test's shortcut. */
const goal = (id: string, threadId: string, over: Partial<Goal> = {}): Goal => ({
  id,
  threadId,
  objective: 'Port the billing exporter to the new client',
  phase: 'active',
  revision: 1,
  rounds: 1,
  maxRounds: 20,
  idleRounds: 0,
  blockReports: 0,
  reason: null,
  evidence: null,
  triggerId: `goal-${id}`,
  budgetId: null,
  owner: 'alice',
  createdBy: 'alice',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
  ...over,
})

const event = (seq: number, kind: GoalEvent['kind'], detail: string): GoalEvent => ({ seq, at: 1_700_000_000_000 + seq, kind, by: 'alice', detail })

const inGoal = (id: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-goal', id), locator)

const loaded = (rows: ReadonlyArray<Goal>) => GoalsMessage.Loaded({ rows: [...rows] })

const running = goal('g-0001', 't1', { objective: 'Port the billing exporter to the new client' })
/** The goal the empty state's form starts: the objective as typed, on the thread the form picked. */
const created = goal('g-0003', 't1', { objective: 'Port the billing exporter', rounds: 0 })
const refusal = 'Could not create the goal: thread t2 already has an open goal — pause or complete it first.'
const stalled = goal('g-0002', 't2', {
  objective: 'Collect the whole 4.1 migration checklist',
  phase: 'paused',
  rounds: 3,
  idleRounds: 3,
  reason: { code: 'stalled', message: 'three rounds produced no new messages, evidence or diff' },
})

describe('Goals on Effect UI', () => {
  it.effect('scene: two goals render both rows, and the stalled one says why it stopped', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalsNoDeps, {})
      s.resolve(LoadGoals, loaded([stalled, running]))
        .expect(inGoal(running.id, Locator.attr('data-goal-phase', 'active')))
        .toExist()
        .expect(inGoal(stalled.id, Locator.attr('data-goal-phase', 'paused')))
        .toExist()
        // Status and last progress on the row itself: a stall names its code and the rounds it lost.
        .expect(inGoal(stalled.id, Locator.text('stalled')))
        .toExist()
        .expect(inGoal(stalled.id, Locator.text('3 idle round(s)')))
        .toExist()
        .expect(inGoal(running.id, Locator.text('round 1/20')))
        .toExist()
        .expect(inGoal(running.id, Locator.text('last progress 2023-11-14 22:15')))
        .toExist()
    }),
  )

  it.effect('scene: Enter opens the focused goal with goals.get, and Close drops the detail', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalsNoDeps, {})
      s.resolve(LoadGoals, loaded([running]))
        .keydown(Locator.attr('data-goal-open', running.id), 'Enter')
        .expectExact(OpenGoal.make({ id: running.id }))
        .resolve(OpenGoal, GoalsMessage.Opened({ goal: running, events: [event(1, 'created', 'created'), event(2, 'round', 'round 1')] }))
        .expect(Locator.attr('data-goal-detail', running.id))
        .toExist()
        .expect(Locator.text('created'))
        .toExist()
        .click(Locator.attr('data-action', 'close-goal'))
        .expect(Locator.attr('data-goal-detail', running.id))
        .toBeAbsent()
    }),
  )

  it.effect('scene: the open goal follows goals.watch of its own thread', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalsNoDeps, {})
      s.resolve(LoadGoals, loaded([running]))
        .click(Locator.attr('data-goal-open', running.id))
        .resolve(OpenGoal, GoalsMessage.Opened({ goal: running, events: [] }))
        // A subscription, not a poll in the view: the round the goal just ran arrives with the goal's own change feed.
        .subscription('goal:"t1"', GoalsMessage.Watched({ goal: { ...running, rounds: 2, updatedAt: 1_700_000_200_000 } }))
        .expect(inGoal(running.id, Locator.text('round 2/20')))
        .toExist()
        // A watch of another goal (another thread's newest) leaves the open one alone.
        .subscription('goal:"t1"', GoalsMessage.Watched({ goal: stalled }))
        .expect(Locator.attr('data-goal-detail', running.id))
        .toExist()
        .expect(Locator.text('Collect the whole 4.1 migration checklist'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an empty panel offers New goal, and a typed objective runs goals.create', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalsNoDeps, {})
      s.resolve(LoadGoals, loaded([]))
        // An empty panel is a sentence and an action: it holds no command line to copy, and no literal backticks.
        .expect(Locator.attr('id', 'goals-empty'))
        .toExist()
        .expect(Locator.text('No goal yet.'))
        .toExist()
        .expect(Locator.text('`'))
        .toBeAbsent()
        // The CLI stays a `<code>` line under the action, for the person who lives in a terminal.
        .expect(Locator.inside(Locator.attr('id', 'goals-empty'), Locator.tag('code')))
        .toHaveText('notre goals create <thread> --objective "…"')
        .click(Locator.attr('data-action', 'new-goal'))
        // Starting a goal needs a thread: the form reads the recent ones, newest first, and starts with the first.
        .resolve(LoadThreads, GoalsMessage.ThreadsLoaded({ threads: [{ id: running.threadId, title: 'Billing exporter' }] }))
        .expect(Locator.attr('aria-label', 'Objective'))
        .toExist()
        .fire(Locator.attr('aria-label', 'Objective'), 'input', { value: 'Port the billing exporter' })
        // The form's one action is the operation itself, not a second copy of the CLI: pressing it runs goals.create.
        .expect(Locator.inside(Locator.attr('id', 'goals-empty'), Locator.attr('data-command', 'goals.create')))
        .toHaveText('Create goal')
        .click(Locator.attr('data-command', 'goals.create'))
        .expectExact(CreateGoal.make({ objective: 'Port the billing exporter', threadId: running.threadId }))
        .resolve(CreateGoal, GoalsMessage.Created({ goal: created }))
        // The goal it started is in the list, and the empty state is gone.
        .expect(inGoal(created.id, Locator.text('Port the billing exporter')))
        .toExist()
        .expect(Locator.attr('id', 'goals-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a refused goals.create keeps the objective and the picked thread, and says what to do next', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GoalsNoDeps, {})
      s.resolve(LoadGoals, loaded([]))
        .expect(Locator.attr('data-action', 'new-goal'))
        .toExist()
        .click(Locator.attr('data-action', 'new-goal'))
        .expect(Locator.attr('data-command', 'goals.create'))
        .toBeDisabled()
        .resolve(
          LoadThreads,
          GoalsMessage.ThreadsLoaded({
            threads: [
              { id: 't1', title: 'Billing exporter' },
              { id: 't2', title: 'Release notes' },
            ],
          }),
        )
        .childEmit(SelectField, 'thread', SelectFieldEvents.Changed({ value: 't2' }))
        .type(Locator.attr('aria-label', 'Objective'), 'Ship the release notes')
        .click(Locator.attr('data-command', 'goals.create'))
        .expectExact(CreateGoal.make({ objective: 'Ship the release notes', threadId: 't2' }))
        .resolve(CreateGoal, GoalsMessage.CreateRefused({ message: refusal }))
        .expect(Locator.attr('id', 'goals-form-error'))
        .toHaveText(refusal)
        .expect(Locator.attr('aria-label', 'Objective'))
        .toHaveValue('Ship the release notes')
        .click(Locator.attr('data-command', 'goals.create'))
        .expectExact(CreateGoal.make({ objective: 'Ship the release notes', threadId: 't2' }))
        .resolve(CreateGoal, GoalsMessage.CreateRefused({ message: refusal }))
        .expect(Locator.attr('data-command', 'goals.create'))
        .toHaveText('Create goal')
        .click(Locator.attr('data-action', 'cancel-goal'))
        .expect(Locator.attr('aria-label', 'Objective'))
        .toBeAbsent()
        .expect(Locator.attr('data-action', 'new-goal'))
        .toExist()
    }),
  )

  it.effect('scene: two panels keep their own selection (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* HtmlScene.make(GoalsNoDeps, {})
      const two = yield* HtmlScene.make(GoalsNoDeps, {})
      one
        .resolve(LoadGoals, loaded([running, stalled]))
        .click(Locator.attr('data-goal-open', running.id))
        .resolve(OpenGoal, GoalsMessage.Opened({ goal: running, events: [] }))
      two.resolve(LoadGoals, loaded([running, stalled]))
      one.expect(Locator.attr('data-goal-detail', running.id)).toExist()
      two.expect(Locator.attr('data-goal-detail', running.id)).toBeAbsent()
      // The second panel opens the other goal; the first keeps the one it opened.
      two.click(Locator.attr('data-goal-open', stalled.id)).resolve(OpenGoal, GoalsMessage.Opened({ goal: stalled, events: [] }))
      two.expect(Locator.attr('data-goal-detail', stalled.id)).toExist()
      one.expect(Locator.attr('data-goal-detail', stalled.id)).toBeAbsent()
      one.expect(Locator.attr('data-goal-detail', running.id)).toExist()
    }),
  )
})
