import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema, type Scope } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const script = JSON.stringify([{ text: ['Release notes outline ready.'] }])

const Threads = Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(Schema.Struct({ id: Schema.String })) }))
const GoalJson = Schema.fromJsonString(Schema.Struct({ id: Schema.String, phase: Schema.String, triggerId: Schema.String }))

describe('mao goals', () => {
  live(
    'create, show, pause, a second goal refused, block, extend refused, complete with evidence, list: one recorded session',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const scriptFile = dirs.file('turns.json')
        yield* dirs.writeFile(scriptFile, script)
        const transcript: Array<string> = []
        const ids: Array<readonly [string, string]> = []
        const mao = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result: CliResult = yield* runCliIn({ home: dirs.home, project: dirs.project, args, env: { MAOCODE_SCRIPTED_MODEL: scriptFile } })
            const rendered = result.failure === undefined ? result.output : `${result.output}error: ${result.failure.message}\nhint: ${result.failure.hint}\n`
            transcript.push(`$ mao ${args.map(arg => (arg.includes(' ') ? `'${arg}'` : arg)).join(' ')}\n${rendered}`)
            return result
          })

        const chat = yield* mao(['chat', 'new', 'Draft the release notes'])
        assert.isTrue(chat.success, chat.output)
        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'list', '--json'] })
        const thread = (yield* Schema.decodeUnknownEffect(Threads)(listed.stdout)).threads[0]?.id ?? ''
        ids.push([thread, '<thread>'])

        const none = yield* mao(['goals', 'show', thread])
        assert.include(none.stdout, 'no goal on this thread')

        const created = yield* mao(['goals', 'create', thread, '--objective', 'Ship the release notes.', '--max-rounds', '5', '--no-start'])
        assert.isTrue(created.success, created.output)
        assert.match(created.stdout, /^goal \S+ · active · round 0\/5/)
        const json = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['goals', 'show', thread, '--json'] })
        const goal = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ goal: Schema.Unknown })))(json.stdout).pipe(
          Effect.flatMap(parsed => Schema.decodeUnknownEffect(GoalJson)(JSON.stringify(parsed.goal))),
        )
        ids.push([goal.triggerId, '<trigger>'], [goal.id, '<goal>'])

        const second = yield* mao(['goals', 'create', thread, '--objective', 'Something else.', '--no-start'])
        assert.include(second.failure?.message, 'already has active goal')

        const paused = yield* mao(['goals', 'pause', goal.id, '--reason', 'waiting for the changelog owner'])
        assert.include(paused.stdout, '· paused ·')
        assert.include(paused.stdout, 'user: waiting for the changelog owner')

        const extend = yield* mao(['goals', 'extend', goal.id, '--rounds', '3', '--justification', 'a paused goal is resumed, not extended'])
        assert.include(extend.failure?.message, 'is paused')

        const completed = yield* mao(['goals', 'complete', goal.id, '--evidence', 'notes merged in docs/releases/0.4.md; links checked'])
        assert.include(completed.stdout, '· complete ·')
        assert.include(completed.stdout, 'evidence: notes merged in docs/releases/0.4.md; links checked')

        const blockDone = yield* mao(['goals', 'block', goal.id, '--reason', 'the release was cancelled by legal'])
        assert.include(blockDone.failure?.message, 'is complete, not active')

        const shown = yield* mao(['goals', 'show', thread])
        assert.include(shown.stdout, 'created\tlocal\tShip the release notes.')
        assert.include(shown.stdout, 'completed\tlocal')
        yield* mao(['goals', 'list'])
        yield* mao(['triggers', 'list'])

        let text = transcript.join('\n')
        for (const [value, placeholder] of ids) text = text.replaceAll(value, placeholder)
        text = text
          .replaceAll(goal.id.slice(0, 8), '<goal8>')
          .replaceAll(/run [0-9a-f-]{36}/g, 'run <run>')
          .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>')
        yield* recordOutput({
          name: 'goals-session',
          command: 'mao goals … (one session: create, show, pause, refusals, complete with evidence, history, list)',
          text,
          replace: [[dirs.root, '<tmp>']],
        })
      }),
    // Each of the ~12 commands boots a runtime (config, SQLite, scripted model) on a temp home.
    60_000,
  )
})
