import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schedule } from 'effect'
import { recordOutput, runCliIn, scratch, startCli } from './harness.ts'

/** The agent answers whatever woke it: two scripted turns (a test fire and a timer wake). */
const modelScript = JSON.stringify([{ text: ['On it: the deploy check is green.'] }, { text: ['Timer wake: nothing left to do.'] }])

describe('mao wake / mao triggers', () => {
  it.live(
    'wake a thread on a timer, a PR, a script and a webhook; list, dry-run, fire, run and read the history',
    () =>
      Effect.gen(function* () {
        const dir = yield* scratch
        yield* dir.writeFile(`${dir.root}/script.json`, modelScript)
        const env = { MAOCODE_SCRIPTED_MODEL: `${dir.root}/script.json`, MAOCODE_SECRET_GH_HOOK: 'unused-in-this-test' }
        const transcript: Array<string> = []
        const mao = (...args: ReadonlyArray<string>) =>
          Effect.tap(runCliIn({ home: dir.home, project: dir.project, args, env }), result =>
            Effect.sync(() =>
              transcript.push(
                `$ mao ${args.map(arg => (/\s/.test(arg) ? `'${arg}'` : arg)).join(' ')}\n${result.output}${result.failure === undefined ? '' : `error: ${result.failure.message}\nhint: ${result.failure.hint}\n`}`,
              ),
            ),
          )

        const created = yield* mao('threads', 'new', 'deploy watch')
        assert.isTrue(created.success, created.output)
        const thread = /[0-9a-f-]{36}/.exec(created.stdout)?.[0] ?? ''

        const timer = yield* mao('wake', thread, 'on', 'timer', '30m', '--message', 'Check the deploy.')
        assert.isTrue(timer.success, timer.output)
        assert.match(timer.stdout, /\ton\ttimer\tafter 30 minutes\t0 fires\twake .* on timer 30m/)
        assert.match(timer.stderr, /after 30 minutes \(once\) → wakes/)
        const timerId = /^(trg_\w+)/.exec(timer.stdout)?.[1] ?? ''

        const pr = yield* mao('wake', thread, 'on', 'pr', 'astahmer/maocode#12', '--event', 'merged')
        assert.match(pr.stdout, /github\.pr\tPR astahmer\/maocode#12 merged/)
        const checks = yield* mao('wake', thread, 'on', 'script', './check.sh')
        assert.match(checks.stdout, /\tscript\tscript \.\/check\.sh\t/)
        const hook = yield* mao('wake', thread, 'on', 'webhook', 'github', '--secret', 'secret:GH_HOOK', '--event', 'pull_request.closed')
        assert.match(hook.stderr, /deliveries: POST <mao serve address>\/hooks\/trg_/)

        const invalid = yield* mao('wake', thread, 'on', 'pr', 'maocode#12')
        assert.isFalse(invalid.success)
        assert.match(invalid.failure?.message ?? '', /owner\/repo#number/)
        assert.match(invalid.failure?.hint ?? '', /astahmer\/maocode#12/, 'the error says how to fix it')

        const listed = yield* mao('triggers', 'list')
        assert.lengthOf(listed.stdout.trim().split('\n'), 4)

        const dry = yield* mao('triggers', 'fire', timerId, '--dry-run')
        assert.match(dry.stdout, /\tdryRun\t.*would fire on timer: test fire/)
        const fired = yield* mao('triggers', 'fire', timerId, '--summary', 'manual check')
        assert.match(fired.stdout, /\tfired\t.*timer: manual check/)

        const quick = yield* mao('wake', thread, 'on', 'timer', '200ms', '--message', 'Second look.')
        const quickId = /^(trg_\w+)/.exec(quick.stdout)?.[1] ?? ''
        const supervisor = yield* startCli({ home: dir.home, project: dir.project, args: ['triggers', 'run'], env })
        const fireLine = yield* supervisor.nextLine
        yield* supervisor.stop
        transcript.push(`$ mao triggers run   # Ctrl-C after the first fire\n${fireLine}\n`)
        assert.match(fireLine, new RegExp(`\\tfired\\t${quickId}\\ttimer: 200 ms elapsed`))

        const history = yield* mao('triggers', 'history')
        assert.match(history.stdout, /fired/)
        const messages = yield* mao('threads', 'messages', thread)
        assert.match(messages.output, /automation:trigger:trg_\w+\tCheck the deploy\./, 'the wake message is posted by the trigger')
        assert.match(messages.output, /On it: the deploy check is green\./, 'and the agent answered it')
        const sources = yield* mao('triggers', 'sources')
        assert.match(sources.stdout, /^timer\t/m)
        assert.match(sources.stdout, /^github\.pr\t/m)

        const ids = [...new Set(transcript.join('\n').match(/trg_\w{8}/g) ?? [])]
        yield* recordOutput({
          name: 'wake',
          command: '# one session: wake a thread on a timer, a PR, a script and a webhook; list, dry-run, fire, run the supervisor, read the history',
          text: transcript.join('\n'),
          replace: [[thread, '<thread>'], ...ids.map((id, index): readonly [string, string] => [id, `<trigger-${index + 1}>`]), [dir.root, '<tmp>']],
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Each command boots the CLI runtime in-process; the last ones run scripted agent turns.
    30_000,
  )

  it.live(
    'the REPL runs the trigger supervisor while it is open: a due timer wakes the thread without mao serve',
    () =>
      Effect.gen(function* () {
        const dir = yield* scratch
        yield* dir.writeFile(`${dir.root}/script.json`, modelScript)
        const env = { MAOCODE_SCRIPTED_MODEL: `${dir.root}/script.json` }
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dir.home, project: dir.project, args, env })
        const thread = /[0-9a-f-]{36}/.exec((yield* mao('threads', 'new', 'repl wake')).stdout)?.[0] ?? ''
        const timer = yield* mao('wake', thread, 'on', 'timer', '1ms', '--message', 'Wake from the REPL.')
        const id = /^(trg_\w+)/.exec(timer.stdout)?.[1] ?? ''
        // A REPL that stays open (no input yet); nothing else supervises.
        const repl = yield* startCli({ home: dir.home, project: dir.project, args: ['repl', '--resume', thread], env, keepOpen: true })
        // Another invocation reads the shared history until the REPL's supervisor recorded the fire.
        const fired = yield* mao('triggers', 'history', id).pipe(
          Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: result => /\tfired\t/.test(result.stdout) }),
          Effect.timeout('10 seconds'),
        )
        yield* repl.stop
        assert.match(fired.stdout, new RegExp(`\\tfired\\t${id}\\ttimer: `))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the CLI runtime for the REPL and for each history read.
    20_000,
  )
})
