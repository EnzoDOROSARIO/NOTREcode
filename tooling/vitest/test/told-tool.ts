import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Console, Effect, FileSystem, Path, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** A tool that tells what a start gave it, for `run-program.test.ts`: every way in and out that `runProgram` stands in for. */
export const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const [ending = ''] = yield* stdio.args
  yield* Console.log(`config ${yield* Config.String('TOLD')} stdin ${yield* Stream.mkString(Stream.decodeText(stdio.stdin))}`)
  yield* Console.log(`folder ${path.resolve('.')} file ${(yield* fs.readFileString('here.txt')).trim()}`)
  yield* fs.writeFileString('left.txt', 'left')
  yield* fs.rename('left.txt', 'moved.txt')
  yield* Console.log(`moved ${yield* fs.readFileString(path.resolve('moved.txt'))}`)
  yield* Console.log(`child ${(yield* spawner.string(ChildProcess.make('sh', ['-c', 'echo "$TOLD $PWD"']))).trim()}`)
  yield* Console.log(`own ${(yield* spawner.string(ChildProcess.make('/bin/sh', ['-c', 'echo "$OWN-$TOLD"'], { env: { OWN: 'own' } }))).trim()}`)
  yield* spawner.exitCode(ChildProcess.make('sh', ['-c', 'echo inherited; echo loud >&2'], { stdout: 'inherit', stderr: 'inherit' }))
  yield* Console.error('told')
  if (ending === 'long') yield* Console.log('0123456789'.repeat(120_000))
  if (ending === 'fail') return yield* Effect.fail(new Error('the tool failed'))
  if (ending === 'code')
    yield* Effect.sync(() => {
      process.exitCode = 3
    })
})

if (import.meta.main) NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
