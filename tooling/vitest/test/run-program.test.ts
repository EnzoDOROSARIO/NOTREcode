import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { runCoded, runProgram } from '../run-program.ts'
import { program } from './told-tool.ts'

const env = { TOLD: 'given' }

/** A folder of its own, holding the file the tool reads by a relative path. */
const folder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
  yield* fs.writeFileString(`${cwd}/here.txt`, 'here\n')

  return cwd
})

const started = Effect.fnUntraced(function* (ending: string, cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const path = yield* Path.Path
  const stdin = Stream.encodeText(Stream.make('typed'))
  const child = yield* spawner.spawn(ChildProcess.make('node', [path.join(import.meta.dirname, 'told-tool.ts'), ending], { cwd, env, extendEnv: true, stdin }))
  const [stdout, stderr, code] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
    { concurrency: 'unbounded' },
  )

  return { stdout, stderr, code: Number(code) }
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
  ] as const)
    it.effect(`answers what a Node start answers when the tool ends with ${String(code)}`, () =>
      Effect.gen(function* () {
        const cwd = yield* folder
        const before = process.exitCode
        const here = yield* runProgram(program, { args: [ending], cwd, env, stdin: 'typed' })
        const real = yield* started(ending, cwd)
        assert.strictEqual(here.code, code)
        assert.deepStrictEqual({ ...here, stdout: lasting(here.stdout) }, { ...real, stdout: lasting(real.stdout) })
        assert.strictEqual(process.exitCode, before)
        assert.include(here.stdout, `folder ${cwd} file here`)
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
      assert.strictEqual((yield* runCoded(tool, { env, extendEnv: false })).code, 1)
      assert.deepStrictEqual(lines, ['TOLD=given'])
    }),
  )
})
