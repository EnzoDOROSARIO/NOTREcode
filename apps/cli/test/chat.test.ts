import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

/** Three scripted turns: read the file, edit it, answer. The edit parks the run on the tool approval until `--yes`. */
const script = JSON.stringify([
  { text: ['Reading.'], toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }], usage: { inputTokens: 10, outputTokens: 3 } },
  { toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }], usage: { inputTokens: 12, outputTokens: 4 } },
  { text: ['Done: ', 'renamed.'], usage: { inputTokens: 14, outputTokens: 5 } },
])

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('chat', () => {
  live(
    'runs a scripted turn that edits a file in the project, streaming its text deltas, approving with --yes',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello world\n')
        const scriptFile = dirs.file('turns.json')
        yield* dirs.writeFile(scriptFile, script)

        const result = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['chat', 'new', 'Change hello to goodbye in notes.txt', '--yes'],
          env: { MAOCODE_SCRIPTED_MODEL: scriptFile },
        })

        assert.isTrue(result.success, result.output)
        // stdout carries the assistant text (one line per step); the transcript also holds stderr diagnostics.
        assert.include(result.output, 'Reading.\n')
        assert.include(result.output, 'Done: renamed.')
        assert.include(result.output, 'completed')
        assert.strictEqual(yield* dirs.read('notes.txt'), 'goodbye world\n')
      }),
    // Boots the full profile (SQLite, tools, agent loop) and runs a three-step turn.
    30_000,
  )

  live(
    'a second message on the same thread continues it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello world\n')
        const scriptFile = dirs.file('turns.json')
        yield* dirs.writeFile(scriptFile, script)
        const first = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['chat', 'new', 'Change hello to goodbye in notes.txt', '--yes'],
          env: { MAOCODE_SCRIPTED_MODEL: scriptFile },
        })
        assert.isTrue(first.success, first.output)

        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'list'] })
        const thread = listed.output.trim().split('\t')[0]
        assert.isString(thread ?? '')

        // A new invocation has its own scripted provider, so it gets its own script.
        const second = dirs.file('second.json')
        yield* dirs.writeFile(second, JSON.stringify([{ text: ['Again.'] }]))
        const continued = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['chat', thread ?? '', 'Say it again', '--yes'],
          env: { MAOCODE_SCRIPTED_MODEL: second },
        })
        assert.isTrue(continued.success, continued.output)
        assert.include(continued.output, 'Again.')

        const runs = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'list'] })
        assert.include(runs.output, 'completed')
        assert.include(runs.output, 'agent.turn')
      }),
    30_000,
  )

  live(
    'without --yes and without a terminal, a parked approval fails with a recovery hint',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello world\n')
        const scriptFile = dirs.file('turns.json')
        yield* dirs.writeFile(scriptFile, script)
        const result = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['chat', 'new', 'Change hello to goodbye in notes.txt'],
          env: { MAOCODE_SCRIPTED_MODEL: scriptFile },
        })
        assert.isFalse(result.success)
        assert.include(result.failure?.message ?? '', 'needs approval')
        assert.include(result.failure?.hint ?? '', '--yes')
        assert.strictEqual(yield* dirs.read('notes.txt'), 'hello world\n', 'the edit did not run')
      }),
    30_000,
  )
})
