import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Scratch, ScratchFailure } from '../src/scratch/instance.ts'

/** The shape `--turns` is for: a turn with a tool call, then the reply after its result. */
const turns = [{ toolCalls: [{ id: 'c1', name: 'read', params: { path: 'hello.txt' } }] }, { text: ['Read it.'] }]

const turnsSchema = Schema.fromJsonString(Schema.Array(Schema.Unknown))

/** A scratch temp dir removed with its scope, and the path of a file inside it. */
const tempDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: 'notrecode-turns-test-' }))
  yield* Effect.addFinalizer(() => fs.remove(dir, { recursive: true }).pipe(Effect.ignore))

  const at = (name: string) => path.join(dir, name)
  return {
    fs,
    at,
    write: (name: string, text: string) => Effect.map(fs.writeFileString(at(name), text), () => at(name)),
  }
})

describe('scratch up --turns', () => {
  it.effect('copies the turns file the flag names onto the script the sealed model reads', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, at, write } = yield* tempDir
        const source = yield* write('turns.json', `${JSON.stringify(turns, null, 2)}\n`)
        const scriptFile = at('script.json')
        yield* Scratch.prepareScript({ turns: source, scriptFile })
        expect(yield* fs.readFileString(scriptFile)).toBe(yield* fs.readFileString(source))
        expect(yield* Schema.decodeUnknownEffect(turnsSchema)(yield* fs.readFileString(scriptFile))).toEqual(turns)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('writes the default replies when the flag is absent', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, at } = yield* tempDir
        const scriptFile = at('script.json')
        yield* Scratch.prepareScript({ turns: undefined, scriptFile })
        expect(yield* Schema.decodeUnknownEffect(turnsSchema)(yield* fs.readFileString(scriptFile))).toEqual(Scratch.scriptedTurns)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a missing path with a hint that names the flag', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { at } = yield* tempDir
        const missing = at('absent.json')
        const error = yield* Effect.flip(Scratch.prepareScript({ turns: missing, scriptFile: at('script.json') }))
        expect(error).toBeInstanceOf(ScratchFailure)
        expect(error.message).toContain(missing)
        expect(error.hint).toContain('--turns')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a file that is not a JSON array of turns, naming the flag', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { at, write } = yield* tempDir
        const source = yield* write('turns.json', JSON.stringify({ turns }))
        const error = yield* Effect.flip(Scratch.prepareScript({ turns: source, scriptFile: at('script.json') }))
        expect(error).toBeInstanceOf(ScratchFailure)
        expect(error.message).toContain('JSON array')
        expect(error.hint).toContain('--turns')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect(
    'up with a missing --turns file exits non-zero naming the flag, without starting an instance',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const host = yield* Host
        const main = path.resolve(import.meta.dirname, '..', 'src', 'scratch', 'main.ts')
        const handle = yield* spawner.spawn(ChildProcess.make(host.execPath, [main, 'up', '--turns', '/nonexistent/turns.json'], { stdin: 'ignore' }))
        const [code, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
          { concurrency: 'unbounded' },
        )
        expect(Number(code)).not.toBe(0)
        expect(`${stdout}\n${stderr}`).toContain('--turns /nonexistent/turns.json')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )
})
