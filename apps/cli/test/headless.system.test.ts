import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const root = new URL('../../../', import.meta.url)

interface Spawned {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

/**
 * Runs `node apps/cli/src/main.ts …` as a real process: the claims here are about the process boundary (stdin pipes,
 * exit codes, signals), so they cannot be checked in-process. `onStdoutLine` sees each stdout line as it arrives.
 */
const mao = (options: {
  readonly args: ReadonlyArray<string>
  readonly env: Record<string, string>
  readonly stdin?: string
  readonly onStdoutLine?: (line: string, signal: (name: 'SIGINT') => Effect.Effect<void>) => Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const path = yield* Path.Path
    const project = yield* path.fromFileUrl(root)
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make('node', [path.join(project, 'apps/cli/src/main.ts'), ...options.args], {
            cwd: project,
            env: options.env,
            extendEnv: true,
            stdin: Stream.make(new TextEncoder().encode(options.stdin ?? '')),
          }),
        )
        const signal = (name: 'SIGINT') => Effect.ignore(child.kill({ killSignal: name }))
        let stdout = ''
        const reading = Stream.decodeText(child.stdout).pipe(
          Stream.splitLines,
          Stream.runForEach(line =>
            Effect.gen(function* () {
              stdout += `${line}\n`
              if (options.onStdoutLine !== undefined) yield* options.onStdoutLine(line, signal)
            }),
          ),
        )
        const [, stderr, exitCode] = yield* Effect.all([reading, Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode], {
          concurrency: 'unbounded',
        })
        return { stdout, stderr, exitCode: Number(exitCode) } satisfies Spawned
      }),
    )
  })

const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cli-system-' })
  const home = path.join(dir, 'home')
  const project = path.join(dir, 'project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  const script = (name: string, turns: ReadonlyArray<unknown>) =>
    Effect.as(fs.writeFileString(path.join(dir, name), JSON.stringify(turns)), path.join(dir, name))
  return { home, project, script, write: (name: string, text: string) => fs.writeFileString(path.join(project, name), text) }
})

const RunState = Schema.Struct({ state: Schema.String })

describe('mao as a process', () => {
  it.live(
    'printf … | mao -p --output-format stream-json: JSON lines on stdout, nothing on stderr, exit 0',
    () =>
      Effect.gen(function* () {
        const dirs = yield* workspace
        yield* dirs.write('notes.txt', 'hello world\n')
        const script = yield* dirs.script('read.json', [
          { text: ['Reading.'], toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }] },
          { text: ['Done.'] },
        ])
        const ran = yield* mao({
          args: ['-p', '--output-format', 'stream-json'],
          stdin: 'read notes.txt',
          env: { MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project, MAOCODE_SCRIPTED_MODEL: script },
        })
        assert.strictEqual(ran.exitCode, 0, ran.stderr)
        assert.strictEqual(ran.stderr, '')
        const types = ran.stdout
          .trim()
          .split('\n')
          .map(line => Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ type: Schema.String })))(line).type)
        assert.strictEqual(types[0], 'system')
        assert.strictEqual(types.at(-1), 'result')
        assert.include(types, 'tool_result')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'Ctrl-C mid-turn interrupts the run (agent.interrupt), exits 130, and the run is cancelled',
    () =>
      Effect.gen(function* () {
        const dirs = yield* workspace
        // `shell.run` parks on approval; --yes answers it, and `runs.approve` then drives the resumed run in this process.
        // The interrupt lands there (the second `running`), while the approved tool runs: the driver must survive it.
        const script = yield* dirs.script('slow.json', [{ toolCalls: [{ name: 'shell_run', params: { command: '/bin/sleep 1' } }] }, { text: ['never'] }])
        const env = { MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project, MAOCODE_SCRIPTED_MODEL: script }
        const sent = yield* Deferred.make<void>()
        let running = 0
        const ran = yield* mao({
          args: ['-p', 'wait a bit', '--yes', '--output-format', 'stream-json'],
          env,
          onStdoutLine: (line, signal) => {
            if (!(line.includes('"type":"run"') && line.includes('"state":"running"'))) return Effect.void
            running += 1
            return running === 2 ? Effect.andThen(signal('SIGINT'), Deferred.succeed(sent, undefined)) : Effect.void
          },
        })
        assert.isTrue(yield* Deferred.isDone(sent), ran.stdout)
        assert.strictEqual(ran.exitCode, 130, ran.stderr)
        const runId = /"runId":"([^"]+)"/.exec(ran.stdout)?.[1] ?? ''
        const shown = yield* mao({ args: ['runs', 'show', runId, '--json'], env })
        assert.strictEqual(
          Schema.decodeUnknownSync(Schema.fromJsonString(RunState))(shown.stdout).state,
          'cancelled',
          `${ran.stdout
            .split('\n')
            .map(line => line.slice(0, 160))
            .join('\n')}\nSTDERR ${ran.stderr}`,
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'mao repl with piped stdin: /new, a message, /approve, /exit; the run is completed and listed by another process',
    () =>
      Effect.gen(function* () {
        const dirs = yield* workspace
        yield* dirs.write('notes.txt', 'hello world\n')
        const script = yield* dirs.script('edit.json', [
          { text: ['Reading.'], toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }] },
          { toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }] },
          { text: ['Edited.'] },
        ])
        const env = { MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project, MAOCODE_SCRIPTED_MODEL: script }
        const ran = yield* mao({ args: ['repl'], env, stdin: '/new\nChange hello to goodbye in notes.txt\n/approve\n/exit\n' })
        assert.strictEqual(ran.exitCode, 0, ran.stderr)
        assert.include(ran.stdout, 'Edited.')
        assert.include(ran.stderr, '⏸ approval needed')
        const runs = yield* mao({ args: ['runs', 'list', '--json'], env })
        assert.include(runs.stdout, '"state": "completed"')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'completion scripts parse in their shells, and usage errors exit 2',
    () =>
      Effect.gen(function* () {
        const dirs = yield* workspace
        const env = { MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project }
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        for (const shell of ['bash', 'zsh'] as const) {
          const script = yield* mao({ args: ['completions', shell], env })
          assert.strictEqual(script.exitCode, 0)
          const file = path.join(dirs.home, `mao.${shell}`)
          yield* fs.writeFileString(file, script.stdout)
          const checked = yield* Effect.scoped(Effect.flatMap(spawner.spawn(ChildProcess.make(shell, ['-n', file])), child => child.exitCode))
          assert.strictEqual(Number(checked), 0, `${shell} -n accepts the script`)
        }
        const bogus = yield* mao({ args: ['--bogus', '--json'], env })
        assert.strictEqual(bogus.exitCode, 2)
        assert.strictEqual(bogus.stdout, '')
        assert.include(bogus.stderr, '"code":"unknown_option"')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
