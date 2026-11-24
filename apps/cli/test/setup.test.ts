import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { offlineReply } from '@maocode/models'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { writeFixtureHome } from '../../../plugins/sessions/test/fixtures.ts'
import { recordOutput, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

interface Step {
  readonly plugin: string
  readonly id: string
  readonly status: string
  readonly action: {
    readonly prompts: ReadonlyArray<{ readonly key: string; readonly default: string | null; readonly choices: ReadonlyArray<string> }>
  } | null
}

const statusOf = (steps: ReadonlyArray<Step>) => Object.fromEntries(steps.map(step => [`${step.plugin}/${step.id}`, step.status]))

// Fourteen in-process `mao` calls, each booting the full CLI profile (SQLite, every capability).
const boots = 20_000

describe('mao setup: a real first run', () => {
  live(
    'detects the CLI logins in a fresh HOME, runs every safe step with --yes, resumes, skips, and the first thread answers',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // A HOME where Claude Code, Codex and OpenCode have been used: their default profiles and session archives exist.
        yield* writeFixtureHome(dirs.home)
        yield* fs.makeDirectory(path.join(dirs.home, '.codex'), { recursive: true })
        // Checking an adopted login runs its CLI's status command: never the user's real CLIs from a test.
        const missing = (kind: string) => ({ binary: `/nonexistent/${kind}` })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'ai-accounts': { config: { cli: { claude: missing('claude'), codex: missing('codex') } } } } } }),
        )
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const replace = [
          [dirs.home, '<home>'],
          [dirs.project, '<project>'],
        ] as const

        const listed = yield* mao('setup')
        assert.isTrue(listed.success, listed.output)
        assert.include(listed.stdout, '◻ ai-accounts/adopt-logins')
        yield* recordOutput({ name: 'setup-first-run', command: 'mao setup', text: listed.output, replace })

        const fresh = JSON.parse((yield* mao('--json', 'setup')).stdout)
        assert.deepInclude(statusOf(fresh.steps), {
          'harness/trust': 'done',
          'ai-accounts/adopt-logins': 'todo',
          'sessions/session-sources': 'todo',
          'sessions/import-recent': 'todo',
          'harness/default-model': 'todo',
          'harness/approvals': 'todo',
          'harness/first-thread': 'todo',
        })
        const order = fresh.steps.map((step: Step) => `${step.plugin}/${step.id}`)
        assert.isBelow(order.indexOf('ai-accounts/adopt-logins'), order.indexOf('harness/default-model'), 'logins are adopted before the model is picked')
        const model = fresh.steps.find((step: Step) => step.id === 'default-model')
        assert.deepStrictEqual(model.action.prompts[0].choices, ['offline/default'], 'no account: the offline fallback is the only choice')
        assert.isFalse(fresh.complete)

        const yes = yield* mao('--json', 'setup', '--yes')
        assert.isTrue(yes.success, yes.output)
        const unattended = JSON.parse(yes.stdout)
        const outcomes = Object.fromEntries(unattended.outcomes.map((each: { step: string; outcome: string }) => [each.step, each.outcome]))
        assert.deepStrictEqual(outcomes, {
          'ai-accounts/adopt-logins': 'done',
          'sessions/session-sources': 'left',
          'sessions/import-recent': 'left',
          'config/profile': 'done',
          'config/own-profile': 'left',
          'harness/default-model': 'done',
          'harness/approvals': 'done',
          'harness/model-account': 'left',
          'harness/first-thread': 'done',
        })
        assert.isTrue(unattended.report.complete)
        // Dogfooding F12: each line says what was adopted, which model and which thread, not only the action's label.
        const messages = Object.fromEntries(unattended.outcomes.map((each: { step: string; message: string }) => [each.step, each.message]))
        assert.strictEqual(messages['ai-accounts/adopt-logins'], 'Adopt logins: claude-default, codex-default, opencode-default')
        assert.strictEqual(messages['harness/default-model'], 'Use this model: offline/default')
        assert.match(messages['harness/first-thread'], /^Create thread: "First thread" \(\S+\)$/u)
        const text = yield* mao('setup', '--yes')
        assert.include(text.stdout, 'setup complete', 'a second run resumes: nothing left to do')
        yield* recordOutput({ name: 'setup-yes', command: 'mao --json setup --yes', text: yes.output, replace })

        const accounts = JSON.parse((yield* mao('--json', 'ops', 'run', 'accounts.list', '{}')).stdout)
        assert.deepStrictEqual(
          accounts.map((view: { account: { id: string; profileDir: string } }) => [view.account.id, view.account.profileDir]),
          [
            ['claude-default', path.join(dirs.home, '.claude')],
            ['codex-default', path.join(dirs.home, '.codex')],
            ['opencode-default', path.join(dirs.home, '.local', 'share', 'opencode')],
          ],
        )
        assert.include((yield* mao('config', 'get', 'agent-loop.defaultModel')).stdout, 'offline/default')
        assert.include((yield* mao('config', 'get', 'approvals.mode')).stdout, 'ask')

        // The offline fallback answers the first question, and says how to add a model.
        const reply = yield* mao('-p', 'What does this project do?')
        assert.isTrue(reply.success, reply.output)
        assert.include(reply.stdout, offlineReply)

        // Skipping is recorded and reversible; a skipped step never blocks completion.
        const skipped = JSON.parse((yield* mao('--json', 'setup', '--skip', 'sessions/session-sources')).stdout)
        assert.strictEqual(statusOf(skipped.steps)['sessions/session-sources'], 'skipped')
        const offered = JSON.parse((yield* mao('--json', 'setup', '--unskip', 'sessions/session-sources')).stdout)
        assert.strictEqual(statusOf(offered.steps)['sessions/session-sources'], 'todo')
        const bad = yield* mao('setup', '--skip', 'nope')
        assert.isFalse(bad.success)
        assert.include(bad.failure?.hint ?? '', '<plugin>/<id>')

        // The import step, run by hand: enable a source, then import the most recent sessions as threads.
        assert.isTrue((yield* mao('sessions', 'enable', 'claude')).success)
        const imported = JSON.parse((yield* mao('--json', 'ops', 'run', 'sessions.importRecent', '{"limit":3}')).stdout)
        assert.isAbove(imported.imported.length, 0)
        const done = JSON.parse((yield* mao('--json', 'setup')).stdout)
        assert.deepInclude(statusOf(done.steps), { 'sessions/session-sources': 'done', 'sessions/import-recent': 'done' })
      }),
    boots,
  )
})
