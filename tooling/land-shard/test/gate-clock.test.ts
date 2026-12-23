import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { GateClock } from '../gate-clock.ts'
import { Runner } from '../runner.ts'

/** `gate-clock.sh`: a run's limit counts the time it ran, not the time a landing gate held its host. */

const clocked = Effect.fnUntraced(function* (input: { readonly script: string; readonly gate: boolean }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const lock = yield* fs.makeTempDirectoryScoped()
  if (input.gate) yield* fs.writeFileString(path.join(lock, 'pid'), `${String(process.pid)}\n`)
  const [command = '', ...args] = GateClock.argv({ script: GateClock.localScript, lock, seconds: 2 })

  return yield* Runner.capture({ command, args: [...args, 'bash', '-c', input.script] })
}, Effect.scoped)

describe('gate-clock', () => {
  it.effect('past its limit the command ends with its children, and the exit is 124', () =>
    Effect.gen(function* () {
      // The grandchild writes its pid: it must be gone with the command.
      const ran = yield* clocked({ gate: false, script: 'sleep 60 & echo "child $!"; wait' })
      assert.strictEqual(ran.code, 124, ran.stdout)
      assert.strictEqual(GateClock.waited(ran.stdout), 0)
      const child = /^child (\d+)$/mu.exec(ran.stdout)?.[1] ?? ''
      assert.notStrictEqual((yield* Runner.capture({ command: 'kill', args: ['-0', child] })).code, 0)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('time under a gate is told and not counted: a run longer than the limit ends with its own code', () =>
    Effect.gen(function* () {
      const ran = yield* clocked({ gate: true, script: 'sleep 4; exit 7' })
      assert.strictEqual(ran.code, 7, ran.stdout)
      assert.isAtLeast(GateClock.waited(ran.stdout), 3)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
