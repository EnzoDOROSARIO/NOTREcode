import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema, type Scope } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const script = JSON.stringify([
  { match: '# Handoff', text: ['Picked up from the brief: checking the cookie path next.'] },
  { match: 'keep going', text: ['Continuing after the handoff.'] },
  { text: ['The cookie path is wrong.'] },
  { text: ['The cookie path is wrong.'] },
])

const ThreadJson = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Threads = Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(Schema.Struct({ id: Schema.String })) }))

const placeholders = (text: string, fixed: ReadonlyArray<readonly [string, string]>) => [
  ...fixed,
  ...[...new Set([...text.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu)].map(match => match[0]))].flatMap((id, index) => [
    [id, `<id${index + 1}>`] as const,
    [id.slice(0, 8), `<id${index + 1}:8>`] as const,
  ]),
]

describe('mao threads tree / diff / brief / handoff', () => {
  live(
    'fork, tree, diff, brief, a summarize handoff that runs, handoff list: one recorded session',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const scriptFile = dirs.file('turns.json')
        yield* dirs.writeFile(scriptFile, script)
        const env = { MAOCODE_SCRIPTED_MODEL: scriptFile }
        const transcript: Array<string> = []
        const mao = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result: CliResult = yield* runCliIn({ home: dirs.home, project: dirs.project, args, env })
            const rendered = result.failure === undefined ? result.output : `${result.output}error: ${result.failure.message}\nhint: ${result.failure.hint}\n`
            transcript.push(`$ mao ${args.map(arg => (arg.includes(' ') ? `'${arg}'` : arg)).join(' ')}\n${rendered}`)
            return result
          })
        const json = (args: ReadonlyArray<string>) =>
          Effect.map(runCliIn({ home: dirs.home, project: dirs.project, args: [...args, '--json'], env }), result => result.stdout)

        assert.isTrue((yield* mao(['chat', 'new', 'Why does login fail after the deploy?'])).success)
        const thread = (yield* Schema.decodeUnknownEffect(Threads)(yield* json(['threads', 'list']))).threads[0]?.id ?? ''
        const fork = yield* Schema.decodeUnknownEffect(ThreadJson)(yield* json(['threads', 'fork', thread, '--at-seq', '1']))
        yield* mao(['threads', 'send', fork.id, 'Try the session store instead.'])

        const tree = yield* mao(['threads', 'tree', fork.id])
        assert.isTrue(tree.success, tree.output)
        assert.include(tree.stdout, `${thread}  Why does login fail after the deploy?  2 msg`)
        assert.include(tree.stdout, `└ ${fork.id}  Why does login fail after the deploy? (fork)  (fork@1)  2 msg`)

        const diff = yield* mao(['threads', 'diff', fork.id])
        assert.include(diff.stdout, 'ancestor\t1 common message(s) through seq 1')
        assert.include(diff.stdout, '[2] local: Try the session store instead.')
        assert.include(diff.stdout, '[2] agent:default: The cookie path is wrong.')

        const brief = yield* mao(['threads', 'brief', thread, '--agent', 'default'])
        assert.include(brief.stdout, '# Handoff: Why does login fail after the deploy?')

        const handed = yield* mao(['threads', 'handoff', thread, '--agent', 'default', '--mode', 'summarize', '--note', 'Check the cookie path.'])
        assert.isTrue(handed.success, handed.output)
        assert.include(handed.stdout, 'summarize handoff')
        const target = /^thread (\S+)/mu.exec(handed.stdout)?.[1] ?? ''
        assert.notStrictEqual(target, thread)
        yield* mao(['handoff', 'list', target])
        yield* mao(['threads', 'tree', thread])
        const messages = yield* mao(['threads', 'messages', target])
        assert.include(messages.output, 'Check the cookie path.')

        const text = transcript.join('\n')
        yield* recordOutput({
          name: 'threads-tree-handoff',
          command: 'mao threads fork|tree|diff|brief|handoff, handoff list (one session)',
          text,
          replace: placeholders(text, [
            [dirs.home, '<home>'],
            [dirs.project, '<project>'],
          ]),
        })
      }),
    // A cold runtime boot per command (SQLite, every built-in) and two scripted turns.
    30_000,
  )

  live(
    'REPL: /fork, /tree, /diff and /handoff continue, which follows the next turn on the same thread',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const scriptFile = dirs.file('turns.json')
        yield* dirs.writeFile(scriptFile, JSON.stringify([{ text: ['The cookie path is wrong.'] }, { text: ['Continuing after the handoff.'] }]))
        const repl = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['repl'],
          env: { MAOCODE_SCRIPTED_MODEL: scriptFile },
          lines: ['Why does login fail after the deploy?', '/fork --at-seq 1', '/tree', '/diff', '/handoff --agent default --mode continue', '/exit'],
        })
        assert.isTrue(repl.success, repl.output)
        // `/fork` is the threads plugin's `/` command: `mao threads fork`'s flags, and the session moves to the branch.
        assert.include(repl.stderr, '[now in ')
        assert.match(repl.stdout, /└ \S+ {2}Why does login fail after the deploy\? \(fork\) {2}\(fork@1\) {2}1 msg/u)
        assert.include(repl.stdout, 'ancestor\t1 common message(s) through seq 1')
        // `/handoff` is the handoff plugin's: `continue` keeps this thread, and the target's turn is followed here.
        assert.include(repl.stdout, 'Continuing after the handoff.')
        yield* recordOutput({
          name: 'repl-tree-handoff',
          command:
            "mao repl  (lines: 'Why does login fail after the deploy?', /fork --at-seq 1, /tree, /diff, /handoff --agent default --mode continue, /exit)",
          text: repl.output,
          replace: placeholders(repl.output, [
            [dirs.home, '<home>'],
            [dirs.project, '<project>'],
          ]),
        })
      }),
    // Boots the REPL runtime once and runs two scripted turns.
    15_000,
  )
})
