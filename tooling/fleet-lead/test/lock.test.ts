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

  it.effect('keeps a lock only a definitive probe may reclaim', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const root = yield* fs.makeTempDirectoryScoped()
      const shims = path.join(root, 'bin')
      yield* fs.makeDirectory(shims)
      const lock = path.join(root, 'host.lock')
      const pidFile = path.join(lock, 'pid')

      // Captured `ps -p <pid> -o pid=` answers from procps-ng on Linux x86_64: a live row is exit 0 with the pid, a pid
      // nobody holds is exit 1 with nothing on either stream, and an invocation `ps` refuses is exit 1 with a diagnostic
      // on stderr. Only the first two say anything about the holder; the last is what another `ps` prints when it does
      // not support `-o pid=`, so it must keep the lock rather than reclaim a live owner's.
      const probeWith = <A, E, R>(body: string, mode: number, use: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const before = globalThis.process.env['PATH']
            globalThis.process.env['PATH'] = `${shims}:${before ?? ''}`
            return before
          }),
          () => fs.writeFileString(path.join(shims, 'ps'), body).pipe(Effect.andThen(fs.chmod(path.join(shims, 'ps'), mode)), Effect.andThen(use)),
          before =>
            Effect.sync(() => {
              if (before === undefined) delete globalThis.process.env['PATH']
              else globalThis.process.env['PATH'] = before
            }),
        )
      const intruder = { lock, pid: 2, token: 'intruder', isAlive: pidIsAlive }
      const holderIdentity = (pid: number) => `${pid}\nholder`

      const holderPid = yield* Effect.scoped(
        Effect.gen(function* () {
          // A real, scoped holder: it blocks reading its stdin, so it is alive for every assertion below.
          const holder = yield* spawner.spawn(ChildProcess.make('sh', ['-c', 'read -r line'], { stdin: 'pipe' }))
          const pid = Number(holder.pid)
          yield* fs.makeDirectory(lock)
          yield* fs.writeFileString(pidFile, holderIdentity(pid))

          expect(yield* pidIsAlive(pid)).toBe(true)
          expect(yield* acquireLock(intruder)).toBeNull()
          expect(yield* fs.readFileString(pidFile)).toBe(holderIdentity(pid))

          // A `ps` that refuses the invocation answers nothing about the holder: unknown retains the lock it cannot verify.
          yield* probeWith(
            `#!/bin/sh\necho 'error: unknown gnu long option' >&2\nexit 1\n`,
            0o755,
            Effect.gen(function* () {
              expect(yield* pidIsAlive(pid)).toBe(true)
              expect(yield* acquireLock(intruder)).toBeNull()
              expect(yield* fs.readFileString(pidFile)).toBe(holderIdentity(pid))
            }),
          )

          // So does a utility that cannot run at all: a `ps` on PATH that is not executable is a failed probe, not a
          // dead holder.
          yield* probeWith(
            '#!/bin/sh\nexit 0\n',
            0o644,
            Effect.gen(function* () {
              expect(yield* pidIsAlive(pid)).toBe(true)
              expect(yield* acquireLock(intruder)).toBeNull()
              expect(yield* fs.readFileString(pidFile)).toBe(holderIdentity(pid))
            }),
          )

          return pid
        }),
      )

      // The scoped holder has exited and been reaped, so the probe is definitive and the existing takeover path applies.
      expect(yield* pidIsAlive(holderPid)).toBe(false)
      const owner = yield* acquireLock({ lock, pid: 42, token: 'fresh', isAlive: pidIsAlive })
      expect(owner).not.toBeNull()
      expect(yield* fs.readFileString(pidFile)).toBe('42\nfresh')
      yield* owner!.release
      expect(yield* fs.exists(lock)).toBe(false)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
