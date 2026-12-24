import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Console, Deferred, Effect, Fiber, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { runCoded, runProgram } from '../run-program.ts'
import { servePrograms } from '../serve-programs.ts'
import { program } from './told-tool.ts'

/** A folder of its own, holding the file the tool reads by a relative path, and named by a link, as macOS's temporary folder is. */
const folder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectoryScoped()
  const cwd = `${root}/link`
  yield* fs.makeDirectory(`${root}/behind`)
  yield* fs.symlink('behind', cwd)
  yield* fs.writeFileString(`${cwd}/here.txt`, 'here\n')
  yield* fs.makeDirectory(`${cwd}/temporary`)

  return cwd
})

/** The environment of a start, with a temporary folder that is not the test's. */
const given = (cwd: string) => ({ TOLD: 'given', TMPDIR: `${cwd}/temporary` })

const started = Effect.fnUntraced(function* (ending: string, cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const path = yield* Path.Path
  const stdin = Stream.encodeText(Stream.make('typed'))
  const child = yield* spawner.spawn(
    ChildProcess.make('node', [path.join(import.meta.dirname, 'told-tool.ts'), ending], { cwd, env: given(cwd), extendEnv: true, stdin }),
  )
  const [stdout, stderr, code] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
    { concurrency: 'unbounded' },
  )

  return { stdout, stderr, code: Number(code) }
})

/** The folder the tool made, so the next start can make it. */
const cleared = Effect.fnUntraced(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem
  yield* Effect.orDie(fs.remove(`${cwd}/sub`, { recursive: true }))
})

/** A log line's time and fiber, and where a stack says it is, differ between any two starts. */
const lasting = (text: string) =>
  text
    .replaceAll(/\[[\d:.]+\] ERROR \(#\d+\)/gu, 'ERROR')
    .split('\n')
    .filter(line => !/^\s+at /u.test(line))
    .join('\n')

describe('runProgram', () => {
  for (const [ending, code] of [
    ['', 0],
    ['code', 3],
    ['fail', 1],
    ['pass', 0],
  ] as const)
    it.effect(`answers what a Node start answers when the tool ends with ${String(code)}${ending === 'pass' ? ' and a child read its input' : ''}`, () =>
      Effect.gen(function* () {
        const cwd = yield* folder
        const before = process.exitCode
        const here = yield* runProgram(program, { args: [ending], cwd, env: given(cwd), stdin: 'typed' })
        yield* cleared(cwd)
        const real = yield* started(ending, cwd)
        assert.strictEqual(here.code, code)
        assert.deepStrictEqual({ ...here, stdout: lasting(here.stdout) }, { ...real, stdout: lasting(real.stdout) })
        assert.strictEqual(process.exitCode, before)
        const behind = yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.realPath(cwd))
        assert.include(here.stdout, `folder ${behind} file here`)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    )

  it.effect('starts a tool again as if it had never run, after a failure and after an exit code of its own', () =>
    Effect.gen(function* () {
      const cwd = yield* folder
      const start = (ending: string) => Effect.ensuring(runProgram(program, { args: [ending], cwd, env: given(cwd), stdin: 'typed' }), cleared(cwd))
      const first = yield* start('')
      assert.deepStrictEqual([(yield* start('fail')).code, (yield* start('code')).code], [1, 3])
      assert.deepStrictEqual(yield* start(''), first)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('keeps the exit code of each of two tools that run side by side, and the test keeps its own', () =>
    Effect.gen(function* () {
      const before = process.exitCode
      const first = yield* Deferred.make<void>()
      const second = yield* Deferred.make<void>()
      const sets = (code: number) =>
        Effect.sync(() => {
          process.exitCode = code
        })
      const reads = Effect.sync(() => process.exitCode)
      // Each has set its code before the other goes on, and the first ends last.
      const one = sets(3).pipe(
        Effect.andThen(Deferred.succeed(first, undefined)),
        Effect.andThen(Deferred.await(second)),
        Effect.andThen(reads),
        Effect.flatMap(Console.log),
      )
      const other = Deferred.await(first).pipe(
        Effect.andThen(reads),
        Effect.flatMap(Console.log),
        Effect.andThen(sets(4)),
        Effect.andThen(Deferred.succeed(second, undefined)),
      )
      const coded = sets(5).pipe(Effect.andThen(Deferred.await(second)), Effect.as(0))
      const ended = yield* Effect.all([runProgram(one), runProgram(other), runCoded(coded)], { concurrency: 'unbounded' })
      assert.deepStrictEqual(
        ended.map(({ code, stdout }) => [code, stdout]),
        [
          [3, '3\n'],
          [4, 'undefined\n'],
          [0, ''],
        ],
      )
      assert.strictEqual(process.exitCode, before)
    }),
  )

  // A pipe holds 64 KiB on Linux: a tool that ends before its reader drained it would lose the rest.
  it.effect('answers the whole of an output longer than a pipe holds, as a Node start does', () =>
    Effect.gen(function* () {
      const cwd = yield* folder
      const here = yield* runProgram(program, { args: ['long'], cwd, env: given(cwd), stdin: 'typed' })
      yield* cleared(cwd)
      const real = yield* started('long', cwd)
      assert.isAbove(here.stdout.length, 1_000_000)
      assert.strictEqual(real.stdout.length, here.stdout.length)
      assert.deepStrictEqual(here, real)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('answers the output that is read only after the exit of the child is known', () =>
    Effect.gen(function* () {
      // A process id answers `kill -0` until the exit was collected, so this line is always later than the exit.
      const late = `echo said; (while kill -0 $$ 2>/dev/null; do :; done; echo late) &`
      const tool = Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, spawner =>
        spawner.exitCode(ChildProcess.make('sh', ['-c', late], { stdout: 'inherit' })),
      )
      assert.deepStrictEqual(yield* runCoded(tool), { code: 0, stdout: 'said\nlate\n', stderr: '' })
    }),
  )

  it.live('does not wait for a process that a child left behind with its output open', () =>
    Effect.gen(function* () {
      // The spawner ends the one left behind once the exit code is answered.
      const leaves = Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, spawner =>
        spawner.exitCode(ChildProcess.make('sh', ['-c', 'echo said; sleep 60 &'], { stdout: 'inherit' })),
      )
      assert.deepStrictEqual(yield* runCoded(leaves), { code: 0, stdout: 'said\n', stderr: '' })
    }),
  )

  it.live('ends an interrupted tool as a signal does: its cleanup is over before the test goes on', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* folder
      const running = yield* Deferred.make<void>()
      // A child's start takes longer than an answer that did not wait for it.
      const cleanup = Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, own => own.exitCode(ChildProcess.make('sh', ['-c', 'echo cleaned >cleaned.txt'])))
      const tool = Deferred.succeed(running, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Effect.orDie(cleanup)),
      )
      const caller = yield* Effect.forkChild(runProgram(tool, { cwd }))
      yield* Deferred.await(running)
      yield* Fiber.interrupt(caller)
      assert.isTrue(yield* fs.exists(`${cwd}/cleaned.txt`))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('gives a tool only the named environment when that is the whole of it', () =>
    Effect.gen(function* () {
      const spawner = Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, live => live.string(ChildProcess.make('/usr/bin/env', [])))
      const seen = Effect.flatMap(spawner, text =>
        Effect.sync(() =>
          text
            .trim()
            .split('\n')
            .filter(line => line.startsWith('TOLD=') || line.startsWith('PATH=')),
        ),
      )
      let lines: ReadonlyArray<string> = []
      const tool = Effect.map(seen, found => {
        lines = found
        return found.length
      })
      assert.strictEqual((yield* runCoded(tool, { env: { TOLD: 'given' }, extendEnv: false })).code, 1)
      assert.deepStrictEqual(lines, ['TOLD=given'])
    }),
  )
})

describe('servePrograms', () => {
  it.live('ends the program of a client that was killed, and answers the next client', () =>
    Effect.gen(function* () {
      const cwd = yield* folder
      const running = yield* Deferred.make<void>()
      const ended = yield* Deferred.make<void>()
      const waiting = Deferred.succeed(running, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(ended, undefined)),
      )
      const port = yield* servePrograms(call => runProgram(call.args[0] === 'wait' ? waiting : Effect.void, { cwd: call.cwd }))
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const call = `exec 8<>"/dev/tcp/127.0.0.1/${port}"; printf '%s\\0' 1 "$PWD" "$PWD" tool.ts "$0" A=b '' >&8; read -r id code <&8; echo "$code"`
      const client = (word: string) => ChildProcess.make('bash', ['-c', call, word], { cwd })
      const killed = yield* spawner.spawn(client('wait'))
      yield* Deferred.await(running)
      yield* killed.kill({ killSignal: 'SIGKILL' })
      yield* Deferred.await(ended)
      assert.strictEqual(yield* spawner.string(client('go')), '0\n')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
