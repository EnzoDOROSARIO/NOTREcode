import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `down` as an agent runs it, through `bash -c "… down --dir <dir>"` (whose own command line names the dir), on an
 * instance stood in by an idle detached Node process: no Vite or Chromium is needed to prove the leftover scan.
 */
const idle = 'setInterval(() => {}, 1000)'

const instance = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const dir = yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: 'maocode-verify-test-' }))
  yield* Effect.addFinalizer(() => fs.remove(dir, { recursive: true }).pipe(Effect.ignore))
  const home = path.join(dir, 'home')
  yield* fs.makeDirectory(home)
  const spawnIdle = spawner.spawn(ChildProcess.make(host.execPath, ['-e', idle, home], { detached: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }))
  const dev = yield* spawnIdle
  const state = {
    dir,
    home,
    project: dir,
    user: dir,
    scriptFile: dir,
    log: dir,
    evidence: dir,
    url: 'http://127.0.0.1:1',
    wsUrl: 'ws://127.0.0.1:1',
    devPid: Number(dev.pid),
    startedAt: '',
  }
  yield* fs.writeFileString(path.join(dir, 'state.json'), JSON.stringify(state))
  return { dir, spawnIdle }
})

const downThroughBash = (dir: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host
    const main = path.resolve(import.meta.dirname, '..', 'src', 'scratch', 'main.ts')
    const handle = yield* spawner.spawn(ChildProcess.make('bash', ['-c', `"${host.execPath}" "${main}" down --dir "${dir}"`], { stdin: 'ignore' }))
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      {
        concurrency: 3,
      },
    )
    return { code: Number(code), stdout, stderr }
  }).pipe(Effect.scoped)

describe('scratch down', () => {
  it.effect(
    'reports 0 processes when the instance stopped, though its own bash -c names the dir',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { dir } = yield* instance
        const result = yield* downThroughBash(dir)
        expect(result.stderr).toBe('')
        expect(result.code).toBe(0)
        expect(result.stdout).toContain('0 processes name it')
        expect(yield* fs.exists(dir)).toBe(false)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: two Node processes and a bash on a loaded machine.
    30_000,
  )

  it.effect(
    'fails and names the PID of a real leftover outside the instance process group',
    () =>
      Effect.gen(function* () {
        const host = yield* Host
        const { dir, spawnIdle } = yield* instance
        // Its own process group, so signalling the instance's group does not reach it: a genuine leftover.
        const planted = yield* spawnIdle
        const pid = Number(planted.pid)
        const result = yield* downThroughBash(dir)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain('teardown left 1 process(es)')
        expect(result.stderr).toContain(`${pid} `)
        yield* host.signalGroup({ pid, signal: 'SIGKILL' })
        yield* planted.exitCode.pipe(Effect.ignore)
        expect(yield* host.isAlive(pid)).toBe(false)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: as above, plus the planted process.
    30_000,
  )
})
