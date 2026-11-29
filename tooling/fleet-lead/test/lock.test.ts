import { describe, it, expect } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { acquireLock, pidIsAlive } from '../lock.ts'

describe('fleet lock', () => {
  it.effect('reports guard contention and incomplete holders', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const lock = path.join(root, 'host.lock')
      const options = { lock, pid: 1, token: 'owner', isAlive: () => Effect.succeed(true) }
      const owner = yield* acquireLock(options)
      yield* fs.makeDirectory(`${lock}.recovery`)
      const release = yield* Effect.flip(owner!.release)
      expect(release.message).toContain('recovery')
      yield* fs.remove(`${lock}.recovery`, { recursive: true })
      yield* fs.remove(path.join(lock, 'pid'))
      const incomplete = yield* Effect.flip(acquireLock(options))
      expect(incomplete.message).toContain('holder')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('excludes live holders, reclaims dead holders and protects successor', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const lock = path.join(root, 'host.lock')
      const first = yield* acquireLock({ lock, pid: 1, token: 'first', isAlive: () => Effect.succeed(true) })
      expect(first).not.toBeNull()
      expect(yield* acquireLock({ lock, pid: 2, token: 'second', isAlive: () => Effect.succeed(true) })).toBeNull()
      const second = yield* acquireLock({ lock, pid: 2, token: 'second', isAlive: () => Effect.succeed(false) })
      expect(second).not.toBeNull()
      yield* first!.release
      expect(yield* fs.readFileString(path.join(lock, 'pid'))).toBe('2\nsecond')
      yield* second!.release
      expect(yield* fs.exists(lock)).toBe(false)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reclaims a lock whose recorded holder has exited, probed for real', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const root = yield* fs.makeTempDirectoryScoped()
      const lock = path.join(root, 'host.lock')
      const recorded = path.join(root, 'holder.pid')
      // A real short-lived holder: the shell writes its own pid and exits, so that pid is dead by the time we probe it.
      yield* spawner.exitCode(ChildProcess.make('sh', ['-c', 'echo $$ > "$1"', 'sh', recorded], { stdin: 'ignore' }))
      const deadPid = Number.parseInt(yield* fs.readFileString(recorded), 10)
      expect(deadPid).toBeGreaterThan(0)
      expect(yield* pidIsAlive(deadPid)).toBe(false)
      expect(yield* pidIsAlive(1)).toBe(true)

      yield* fs.makeDirectory(lock)
      yield* fs.writeFileString(path.join(lock, 'pid'), `${deadPid}\nstale-owner`)
      const owner = yield* acquireLock({ lock, pid: 42, token: 'fresh', isAlive: pidIsAlive })
      expect(owner).not.toBeNull()
      expect(yield* fs.readFileString(path.join(lock, 'pid'))).toBe('42\nfresh')
      yield* owner!.release
      expect(yield* fs.exists(lock)).toBe(false)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
