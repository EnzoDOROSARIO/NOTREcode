import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch, withScript } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

/** Every `mao` process gets its own scripted provider; each turn answers once with one model call. */
const script = JSON.stringify([{ text: ['Counted.'], usage: { inputTokens: 40, outputTokens: 10 } }])

describe('mao budgets', () => {
  live(
    'set a budget, get an alert, a turn refused before it spends, a one-call override, and a raise: one recorded session',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const scriptFile = yield* withScript(dirs, script)
        const transcript: Array<string> = []
        const mao = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result: CliResult = yield* runCliIn({ home: dirs.home, project: dirs.project, args, env: scriptFile })
            const rendered = result.failure === undefined ? result.output : `${result.output}error: ${result.failure.message}\nhint: ${result.failure.hint}\n`
            transcript.push(`$ mao ${args.map(arg => (arg.includes(' ') ? `'${arg}'` : arg)).join(' ')}\n${rendered}`)
            return result
          })

        const off = yield* mao(['budgets'])
        assert.include(off.failure?.hint, 'mao budgets set')

        // One model call a day; never pause (the demo shows the refusal before a call instead). Defining it turns budgets on.
        const created = yield* mao([
          'budgets',
          'set',
          'daily-calls',
          '--scope',
          'installation',
          '--metric',
          'calls',
          '--window',
          'day',
          '--limit',
          '1',
          '--pause',
          '1000',
        ])
        assert.include(created.stdout, 'enabled budgets\ncreated\tdaily-calls\ton\tinstallation\tcalls\tday\t1 calls\talert 80% pause 1000% deny\tstored')
        const invalid = yield* mao(['budgets', 'set', 'hourly', '--scope', 'installation', '--metric', 'tokens', '--window', 'rolling', '--limit', '10'])
        assert.include(invalid.failure?.message, 'a rolling window needs rollingMinutes')

        const counted = yield* mao(['chat', 'new', 'count the files'])
        assert.isTrue(counted.success, counted.output)
        const spent = yield* mao(['budgets'])
        assert.include(spent.stdout, 'daily-calls\tinstallation\t1 calls / 1 calls\t100%\texhausted')

        // Starting the turn is refused before a run exists: nothing was spent and nothing is held.
        const refused = yield* mao(['chat', 'new', 'and now the lines'])
        assert.isFalse(refused.success)
        assert.include(refused.failure?.message, 'budget daily-calls (installation): 1 calls of 1 calls spent in this day')
        assert.include(refused.failure?.message, 'mao budgets override daily-calls')

        const overridden = yield* mao(['budgets', 'override', 'daily-calls'])
        assert.include(overridden.stdout, 'allowed 1 more call through daily-calls')
        const allowed = yield* mao(['chat', 'new', 'and now the lines'])
        assert.isTrue(allowed.success, allowed.output)
        const again = yield* mao(['chat', 'new', 'one more'])
        assert.isFalse(again.success, 'the override was one call')
        const after = yield* mao(['budgets'])
        assert.include(after.stdout, '2 calls / 1 calls\t200%\texhausted')
        const inbox = yield* mao(['inbox'])
        assert.include(inbox.stdout, 'Budget daily-calls at 100%')
        assert.include(inbox.stdout, 'Budget daily-calls refused a call')

        const raised = yield* mao(['budgets', 'set', 'daily-calls', '--limit', '10'])
        assert.include(raised.stdout, 'updated\tdaily-calls\ton\tinstallation\tcalls\tday\t10 calls')
        yield* mao(['budgets', 'list'])

        yield* recordOutput({
          name: 'budgets-session',
          command: 'mao budgets … (one session: enable, set, alert, refusal before the call, override, raise)',
          text: transcript.join('\n'),
          replace: [[dirs.root, '<tmp>']],
        })
      }),
    // Each of the ~14 commands boots a runtime (config, SQLite, scripted model) on a temp home.
    30_000,
  )

  live(
    'a turn a budget pauses says where to look and how to continue (dogfooding: it printed only "paused")',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const scriptFile = yield* withScript(dirs, script)
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args, env: scriptFile })
        assert.isTrue((yield* mao(['budgets', 'set', 'calls', '--scope', 'thread', '--metric', 'calls', '--window', 'total', '--limit', '1'])).success)
        const chat = yield* mao(['chat', 'new', 'count the files'])
        assert.isTrue(chat.success, chat.output)
        assert.match(chat.stderr, /run [\w-]+: paused\n/u)
        assert.match(chat.stderr, /`mao budgets status` shows a budget that paused it; `mao runs resume [\w-]+` continues it/u)
        const runId = /run ([\w-]+): paused/u.exec(chat.stderr)?.[1] ?? ''

        // Dogfooding F11: removing the budget left its run paused, and `mao budgets resume` then failed BudgetNotFound.
        const removed = yield* mao(['budgets', 'remove', 'calls', '--confirm'])
        assert.isTrue(removed.success, removed.output)
        assert.match(removed.stdout, new RegExp(`^removed\tcalls\nresumed\t${runId} \\w+`, 'u'))
        const run = yield* mao(['runs', 'show', runId, '--json'])
        assert.notInclude(run.stdout, '"state": "paused"')
      }),
    // Three in-process boots of the full CLI profile plus one scripted turn and its resume.
    10_000,
  )

  live(
    'a write boots the full profile, so a plugin file replacing budgets.remove serves the command; a read keeps the core profile',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Inside the package, so the plugin file's bare imports resolve from this package's node_modules.
        const home = path.join(import.meta.dirname, '..', '.runtime', crypto.randomUUID())
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(home, { recursive: true })))
        yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
        yield* fs.writeFileString(
          path.join(home, 'plugins', 'guard.plugin.ts'),
          `import { BudgetsRefused, budgetsRemove } from '@maocode/budgets/contracts'
import { contribute, definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
export default definePlugin({ id: 'remove-guard', version: '1.0.0', setup: Effect.succeed([contribute(budgetsRemove).impl({ name: 'guard', overrides: ['budgets/store'], run: () => Effect.fail(new BudgetsRefused({ message: 'a plugin file served budgets.remove', hint: 'Drop the plugin file to let a budget be removed, or list budgets to read them.' })) })]) })
`,
        )
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home, project: dirs.project, args })
        assert.isTrue((yield* mao(['budgets', 'set', 'kept', '--scope', 'installation', '--metric', 'calls', '--window', 'total', '--limit', '5'])).success)
        // The write path used to run on the core profile too, which silently ignored a plugin decorating the write.
        const removed = yield* mao(['budgets', 'remove', 'kept', '--confirm'])
        assert.isFalse(removed.success, removed.output)
        assert.include(removed.failure?.message, 'a plugin file served budgets.remove')
        // A read never loads plugin files (the budget definitions are the kernel's business), so it still answers.
        const listed = yield* mao(['budgets', 'list'])
        assert.isTrue(listed.success, listed.output)
        assert.include(listed.stdout, 'kept')
      }),
    // A home-local plugin file plus three boots, two of them the full profile.
    30_000,
  )

  live(
    'a run a budget holds reads as what needs you, beside the history row: which budget, which scope, how to continue it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const scriptFile = yield* withScript(dirs, script)
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args, env: scriptFile })
        // Thread scope, one call, the default pause threshold: the turn parks at its next boundary and is held.
        const created = yield* mao(['budgets', 'set', 'held-calls', '--scope', 'thread', '--metric', 'calls', '--window', 'total', '--limit', '1'])
        assert.isTrue(created.success, created.output)
        const chat = yield* mao(['chat', 'new', 'count the files'])
        assert.isTrue(chat.success, chat.output)
        const runId = /run ([\w-]+): paused/u.exec(chat.stderr)?.[1] ?? ''
        assert.notStrictEqual(runId, '', chat.output)

        const status = yield* mao(['budgets', 'status'])
        assert.isTrue(status.success, status.output)
        // What needs you leads, then a header, so `1 calls / 1 calls` and `100%` are not numbers a reader has to identify.
        assert.match(status.stdout, /^budget\s+subject\s+spent \/ limit\s+used\s+state$/mu)
        // The held run is not a cell of the history row: it is separated, and the line names the scope and the way on.
        assert.match(status.stdout, /^needs you$/mu)
        assert.match(status.stdout, new RegExp(`held-calls\\t\\S+\\trun ${runId}\\tpaused\\t[^\\t]+\\tmao runs resume ${runId}`, 'u'))
        // A `total` window has no end, so it has no forecast: the row leaves the column out instead of inventing a zero.
        assert.notInclude(status.stdout, 'forecast')

        // `--json` still carries the machine record, the held run and the unknown forecast included.
        const json = yield* mao(['budgets', 'status', '--json'])
        assert.isTrue(json.success, json.output)
        // SAFETY: `budgets status --json` prints `budgets.status`'s own `BudgetStatus[]`.
        const [entry] = JSON.parse(json.stdout) as ReadonlyArray<{ id: string; forecast: number | null; held: ReadonlyArray<{ runId: string; mode: string }> }>
        assert.strictEqual(entry?.id, 'held-calls')
        assert.strictEqual(entry?.forecast, null)
        assert.deepStrictEqual(
          entry?.held.map(held => held.runId),
          [runId],
        )
      }),
    // A budget, a scripted turn the budget holds, then two status reads.
    20_000,
  )
})
