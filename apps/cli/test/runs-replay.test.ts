import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema, type Scope } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const Runs = Schema.fromJsonString(Schema.Array(Schema.Struct({ runId: Schema.String })))

describe('mao runs record / replay / diff-records', () => {
  live(
    'records two agent turns, replays one without a model call, and explains how the two differ',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const scriptFile = dirs.file('turns.json')
        yield* dirs.writeFile(scriptFile, JSON.stringify([{ text: ['Release notes outline ready.'] }]))
        // Each CLI process starts the script over; the replays get none, so a model call there would fail the replay.
        const noModel = dirs.file('no-turns.json')
        yield* dirs.writeFile(noModel, '[]')
        const transcript: Array<string> = []
        const mao = (args: ReadonlyArray<string>, record = true, script = scriptFile) =>
          Effect.gen(function* () {
            const result: CliResult = yield* runCliIn({ home: dirs.home, project: dirs.project, args, env: { MAOCODE_SCRIPTED_MODEL: script } })
            const rendered = result.failure === undefined ? result.output : `${result.output}error: ${result.failure.message}\nhint: ${result.failure.hint}\n`
            if (record) transcript.push(`$ mao ${args.map(arg => (arg.includes(' ') ? `'${arg}'` : arg)).join(' ')}\n${rendered}`)
            return result
          })

        assert.isTrue((yield* mao(['chat', 'new', 'Draft the release notes'])).success)
        const first = (yield* Schema.decodeUnknownEffect(Runs)((yield* mao(['runs', 'list', '--json'], false)).stdout))[0]?.runId ?? ''

        const record = yield* mao(['runs', 'record', first])
        assert.isTrue(record.success, record.output)
        assert.match(record.stdout, /^run \S+ · agent\.turn · input [0-9a-f]{16} · pin [0-9a-f]{16}/)
        assert.match(record.stdout, /plugin {2}agent-loop@\S+\t#[0-9a-f]{16}/)
        assert.match(record.stdout, /step {4}step:1:model\tscripted\/default\tsystem [0-9a-f]{16}\ttools [0-9a-f]{16}/)

        const replay = yield* mao(['runs', 'replay', first], true, noModel)
        assert.isTrue(replay.success, replay.output)
        assert.match(replay.stdout, /^identical\t\S+ · agent\.turn · completed · \d+ of \d+ steps/)
        assert.include(replay.stdout, 'without repeating an effect')
        const until = yield* mao(['runs', 'replay', first, '--until', '1'], true, noModel)
        assert.match(until.stdout, /^stopped\t/)

        assert.isTrue((yield* mao(['chat', 'new', 'Draft the changelog'])).success)
        const runs = yield* Schema.decodeUnknownEffect(Runs)((yield* mao(['runs', 'list', '--json'], false)).stdout)
        const second = runs.find(run => run.runId !== first)?.runId ?? ''
        const diff = yield* mao(['runs', 'diff-records', '--a', first, '--b', second])
        assert.isTrue(diff.success, diff.output)
        assert.include(diff.stdout, 'different')
        assert.include(diff.stdout, 'step:1:model.messages\tthe conversation sent to the model differs')

        let text = transcript.join('\n')
        text = text.replaceAll(first, '<run-a>').replaceAll(second, '<run-b>').replaceAll(dirs.root, '<tmp>')
        text = text.replace(/\b[0-9a-f]{16}\b/g, '<hash>').replace(/sha256:[0-9a-f]{64}/g, 'sha256:<hash>')
        yield* recordOutput({ name: 'runs-replay-session', command: 'mao runs record / replay / diff-records (one session)', text, replace: [] })
      }),
    // Six one-shot CLI boots and two scripted agent turns.
    30_000,
  )
})
