import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { splitWords } from '../src/commands/repl.ts'
import { runCliIn, type Scratch, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const editScript = [
  { text: ['Reading.'], toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }] },
  { toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }] },
  { text: ['Edited.'] },
]

const withScript = (dirs: Scratch, turns: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const file = dirs.file('turns.json')
    yield* dirs.writeFile(file, JSON.stringify(turns))
    return { MAOCODE_SCRIPTED_MODEL: file }
  })

describe.concurrent('mao repl (line mode, scripted terminal)', () => {
  live(
    '/new, a message that parks on an approval, /approve, a table command, /exit: the turn completes and stays durable',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello world\n')
        const result = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['repl'],
          env: yield* withScript(dirs, editScript),
          lines: ['/new', 'Change hello to goodbye in notes.txt', '/approve', '/runs list', '/exit'],
        })
        assert.isTrue(result.success, result.output)
        assert.include(result.stderr, '[thread ')
        assert.include(result.stderr, '⏸ approval needed')
        assert.include(result.stdout, 'Reading.\n')
        assert.include(result.stdout, 'Edited.\n')
        assert.match(result.stdout, /\tcompleted\tagent\.turn\t/, '/runs list ran the table command in the REPL runtime')
        assert.strictEqual(yield* dirs.read('notes.txt'), 'goodbye world\n')

        const runs = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'list'] })
        assert.match(runs.stdout, /\tcompleted\tagent\.turn\t/, 'another process sees the same run')
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const history = yield* fs.readFileString(path.join(dirs.home, 'history'))
        assert.include(history, 'Change hello to goodbye in notes.txt\n/approve\n')
      }),
    20_000,
  )

  live(
    'leaving with a parked turn loses nothing: the run waits, and `mao runs approve` finishes it from another process',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello world\n')
        const left = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['repl'],
          env: yield* withScript(dirs, editScript),
          lines: ['Change hello to goodbye in notes.txt'],
        })
        assert.isTrue(left.success, left.output)
        assert.include(left.stderr, 'still waits for approval')
        const runs = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'list'] })
        const runId = /^(\S+)\twaitingApproval\tagent\.turn/m.exec(runs.stdout)?.[1]
        assert.isString(runId, runs.stdout)
        const approved = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['runs', 'approve', runId ?? ''],
          env: yield* withScript(dirs, [{ text: ['Finished elsewhere.'] }]),
        })
        assert.include(approved.stdout, 'approved\tcompleted', approved.output)
      }),
    20_000,
  )

  live(
    'slash commands for threads, model and agent; !cmd runs in the project; @path attaches a file; unknown commands keep the REPL alive',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('spec.md', 'remember the word banana\n')
        const result = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['repl'],
          env: yield* withScript(dirs, [{ text: ['Noted.'] }]),
          lines: [
            '/nope',
            '!echo from-the-shell',
            '/agent',
            '/model scripted/default',
            'read @spec.md please',
            '/threads',
            '/status',
            '/ops describe threads.list',
            '/quit',
          ],
        })
        assert.isTrue(result.success, result.output)
        assert.include(result.stderr, 'unknown command /nope')
        assert.include(result.stdout, 'from-the-shell')
        assert.match(result.stdout, /^\* default\t/m)
        assert.include(result.stderr, '[model scripted/default for the next turns]')
        assert.include(result.stderr, '[attached spec.md]')
        assert.include(result.stdout, 'Noted.')
        assert.match(result.stdout, /^\* \S+\tread @spec\.md please$/m)
        assert.include(result.stdout, 'agent   (default) · model scripted/default')
        assert.include(result.stdout, 'threads.list\tquery')
      }),
    20_000,
  )

  it('splits slash arguments like a shell with simple quotes', () => {
    assert.deepStrictEqual(splitWords(`ops run threads.create '{"title":"a b"}'`), ['ops', 'run', 'threads.create', '{"title":"a b"}'])
    assert.deepStrictEqual(splitWords('reject "too risky now"'), ['reject', 'too risky now'])
  })
})
