import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

const root = new URL('../../../', import.meta.url)

/** Three scripted turns: read the file, edit it, answer. The edit parks the run on the tool approval until `--yes`. */
const script = JSON.stringify([
  { text: ['Reading.'], toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }], usage: { inputTokens: 10, outputTokens: 3 } },
  { toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }], usage: { inputTokens: 12, outputTokens: 4 } },
  { text: ['Done: ', 'renamed.'], usage: { inputTokens: 14, outputTokens: 5 } },
])

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe.concurrent('chat', () => {
  live(
    'an unknown agent fails with a message that names it, not an empty line',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const scriptFile = dirs.file('turns.json')
        yield* dirs.writeFile(scriptFile, script)
        const result = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['chat', 'new', 'hi', '--agent', 'nobody'],
          env: { MAOCODE_SCRIPTED_MODEL: scriptFile },
        })
        assert.isFalse(result.success)
        assert.include(result.failure?.message ?? '', 'nobody')
        assert.include(result.failure?.hint ?? '', 'agents.list')
      }),
    30_000,
  )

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

        // A thread created by the command records the project root it was created in, not null.
        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'list'] })
        const created = listed.output.trim().split('\t')[0] ?? ''
        const shown = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'show', created] })
        assert.include(shown.output, `project ${dirs.project}`)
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

        // The hint's other path: approve from another shell. That process resumes the turn on the plugins it pinned.
        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'list'] })
        const runId = /^([0-9a-f-]{36})\twaitingApproval\tagent\.turn/m.exec(listed.output)?.[1] ?? ''
        assert.notStrictEqual(runId, '', listed.output)
        const rest = dirs.file('rest.json')
        yield* dirs.writeFile(rest, JSON.stringify([{ text: ['Done after approval.'] }]))
        const approved = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'approve', runId], env: { MAOCODE_SCRIPTED_MODEL: rest } })
        assert.isTrue(approved.success, approved.output)
        assert.include(approved.output, 'approved\tcompleted', 'no PlanDrift: the approving command boots the plugins the turn pinned')
        // The approved edit itself is refused in this process: read receipts are per process (tools-core never allows a
        // blind write), so the model gets FileNotRead and would re-read. The turn still reached its final answer.
        const shown = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'list'] })
        const threadId = shown.output.split('\t')[0] ?? ''
        assert.include((yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'show', threadId] })).output, 'Done after approval.')
      }),
    30_000,
  )

  live(
    'an external runtime finishes with its run: no wait for an agent.events TurnFinished it never publishes',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const project = yield* path.fromFileUrl(root)
        // The plugin file lives inside @maocode/agent-runtimes, so its relative import (and that package's deps) resolve.
        const plugins = path.join(project, 'plugins', 'agent-runtimes', '.runtime', `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`)
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(plugins, { recursive: true })))
        yield* fs.makeDirectory(plugins, { recursive: true })
        const fakeCli = path.join(project, 'plugins', 'agent-runtimes', 'test', 'fixtures', 'fake-cli.mjs')
        yield* fs.writeFileString(
          path.join(plugins, 'external.plugin.ts'),
          `import { claudeCodeRuntime } from '../../src/index.ts'
const claude = claudeCodeRuntime({ binary: process.execPath, args: [${JSON.stringify(fakeCli)}] })
export default claude
`,
        )
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { directories: [plugins] } }))

        const result = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['chat', 'new', 'summarize the readme', '--agent', 'claude-code', '--yes'],
        })

        assert.isTrue(result.success, result.output)
        // Completion comes from the run's terminal state (runs.watch replay + runs.get), not from agent.events.
        assert.match(result.output, /^run [0-9a-f-]{36}: completed$/m)
        const runs = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'list'] })
        assert.match(runs.output, /\tagent\.external\.claude-code\t/)
      }),
    // Below the 5 s the old agent.events wait added: this command must finish as soon as its run is terminal.
    4_000,
  )
})
