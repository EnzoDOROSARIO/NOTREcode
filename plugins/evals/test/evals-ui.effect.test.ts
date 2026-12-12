// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { evalsHistory, evalsTasks } from '../src/contracts.ts'
import { CreateEval, EvalsMessage, EvalsNoDeps, LoadEvals } from '../src/ui/evals.ts'

/**
 * The Evals panel: the install's tasks with where each comes from, every stored result as one row per task and
 * configuration (score, passes, cost, time, model), and New eval, which writes a task file through `evals.new`.
 */

const tasks: typeof evalsTasks.output.Type = {
  tasks: [
    {
      task: {
        id: 'fix-failing-test',
        title: 'Fix the bug a failing test shows',
        prompt: 'Fix it.',
        scorers: [{ type: 'command', run: 'node --test' }],
        threshold: 1,
        tokenGuess: { input: 1, output: 1 },
      },
      source: '/repo/.notrecode/evals/fix-failing-test.eval.json',
      hash: 'a'.repeat(64),
    },
    {
      task: {
        id: 'create-file',
        title: 'Create a file',
        prompt: 'Create it.',
        scorers: [{ type: 'file-equals', path: 'a', content: 'a' }],
        tokenGuess: { input: 1, output: 1 },
      },
      source: 'built-in',
      hash: 'b'.repeat(64),
    },
  ],
  skipped: [{ file: '/repo/.notrecode/evals/broken.eval.json', reason: 'not a valid eval task: Missing key' }],
}

const row = (config: string, passed: number): (typeof evalsHistory.output.Type)[number] => ({
  evalId: 'e1',
  at: 1,
  task: 'fix-failing-test',
  config,
  model: 'opencode-go/deepseek-v4.1-flash',
  role: config,
  taskHash: 'a'.repeat(64),
  roleHash: 'c'.repeat(64),
  skillHash: null,
  dry: false,
  runs: 1,
  passed,
  score: passed === 1 ? 1 : 0.43,
  costMicros: 4_905,
  costEstimated: false,
  millis: 28_400,
})

const loaded = (history: typeof evalsHistory.output.Type) => EvalsMessage.Loaded({ tasks, history })

describe('Evals on Effect UI', () => {
  it.effect('scene: tasks name their source, a skipped file says why, and each result row reads score, passes, cost, time and model', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EvalsNoDeps, {})
      s.resolve(LoadEvals, loaded([row('executor', 1), row('cheap-executor', 0)]))
        .expect(Locator.attr('data-panel-title'))
        .toHaveText('Evals')
        .expect(Locator.attr('data-panel-count', '2'))
        .toExist()
        .expect(Locator.attr('data-eval-task', 'fix-failing-test'))
        .toHaveText(/fix-failing-test.*project · 1 scorer · pass at 1/)
        .expect(Locator.attr('data-eval-task', 'create-file'))
        .toHaveText(/built in/)
        .expect(Locator.attr('data-eval-skipped', '/repo/.notrecode/evals/broken.eval.json'))
        .toHaveText(/Missing key/)
        .expect(Locator.inside(Locator.attr('data-eval-result', 'e1/fix-failing-test/executor'), Locator.attr('data-eval-facts')))
        .toHaveText('score 1.00 · 1/1 passed · $0.0049 · 28 s · opencode-go/deepseek-v4.1-flash')
        .expect(Locator.attr('data-eval-result', 'e1/fix-failing-test/cheap-executor'))
        .toHaveText(/fail.*score 0\.43 · 0\/1 passed/)
    }),
  )

  it.effect('scene: a cost the runner estimated because the provider reported none reads with a ~', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EvalsNoDeps, {})
      s.resolve(LoadEvals, loaded([{ ...row('executor', 0), costEstimated: true }]))
        .expect(Locator.inside(Locator.attr('data-eval-result', 'e1/fix-failing-test/executor'), Locator.attr('data-eval-facts')))
        .toHaveText('score 0.43 · 0/1 passed · ~$0.0049 · 28 s · opencode-go/deepseek-v4.1-flash')
    }),
  )

  it.effect('scene: with no result yet it names the commands that make one', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EvalsNoDeps, {})
      s.resolve(LoadEvals, loaded([]))
        .expect(Locator.attr('data-eval-results-empty'))
        .toHaveText(/No eval has run yet\..*notre evals estimate, then notre evals run/)
    }),
  )

  it.effect('scene: New eval asks for a name, Enter writes the file through evals.new, and the panel says where and reloads', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EvalsNoDeps, {})
      s.resolve(LoadEvals, loaded([]))
        .click(Locator.attr('data-eval-new-open'))
        .expect(HtmlLocator.label('Name'))
        .toExist()
        .expect(Locator.attr('data-eval-new-open'))
        .toBeAbsent()
        .type(HtmlLocator.label('Name'), 'usage-docs')
        .keydown(HtmlLocator.label('Name'), 'Enter')
        .expectExact(CreateEval.make({ name: 'usage-docs' }))
        .resolve(CreateEval, EvalsMessage.Created({ file: '/repo/.notrecode/evals/usage-docs.eval.json' }))
        .expect(Locator.attr('data-eval-created'))
        .toHaveText('Wrote /repo/.notrecode/evals/usage-docs.eval.json. Edit it, then estimate it.')
        .expect(HtmlLocator.label('Name'))
        .toBeAbsent()
        .resolve(LoadEvals, loaded([]))
        .expect(Locator.attr('data-eval-created'))
        .toExist()
    }),
  )

  it.effect('scene: a refused name stays in the form with the reason, and Cancel closes it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EvalsNoDeps, {})
      s.resolve(LoadEvals, loaded([]))
        .click(Locator.attr('data-eval-new-open'))
        .type(HtmlLocator.label('Name'), 'Bad Name')
        .click(Locator.attr('data-eval-new-create'))
        .resolve(CreateEval, EvalsMessage.CreateFailed({ message: 'Use lower case letters, digits and dashes, starting with a letter.' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Use lower case letters, digits and dashes, starting with a letter.')
        .click(Locator.attr('data-eval-new-cancel'))
        .expect(HtmlLocator.label('Name'))
        .toBeAbsent()
        .expect(Locator.attr('data-eval-new-open'))
        .toExist()
    }),
  )
})
