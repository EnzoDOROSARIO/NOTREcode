import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

/** Drop is a built-in that ships off: every case turns it on in a fresh home, the way a person does once. */
const enabled = (directory: string) => runCliIn({ home: directory, project: directory, args: ['plugins', 'enable', 'drop'] })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 60_000)

describe('mao drop', () => {
  live('refuses an oversize file before any call, and names the setting that raises the limit', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const dirs = yield* scratch
      yield* enabled(dirs.home)
      const big = dirs.file('big.bin')
      // 20 MiB is the default limit: one byte over must fail on this side of the wire, with no target resolved yet.
      yield* fs.writeFile(big, new Uint8Array(20 * 1024 * 1024 + 1))
      const refused = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['drop', 'send', 'phone', big] })
      assert.isFalse(refused.success)
      assert.include(refused.failure?.message, 'above this installation’s 20971520-byte drop limit')
      assert.include(refused.failure?.hint, 'drop.maxBytes')
    }),
  )

  live('refuses a secret handed as a file argument, and never accepts a secret as an argument', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* enabled(dirs.home)
      const file = dirs.file('key.txt')
      yield* dirs.writeFile(file, 'sk-the-value')
      const refused = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['drop', 'send', 'phone', '--secret', file] })
      assert.isFalse(refused.success)
      assert.include(refused.failure?.message, 'a secret is typed, never read from a file')
      // The value never reaches an error, a hint or the output.
      assert.notInclude(refused.output, 'sk-the-value')
    }),
  )

  live('a secret read from a pipe whose target never resolves is refused, and the secret never reaches the output', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* enabled(dirs.home)
      // The target is resolved first: nothing pollutes stdin, and the refusal names the pairing that would fix it.
      const secret = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['drop', 'send', 'phone', '--secret'], stdin: 'sk-the-value' })
      assert.isFalse(secret.success)
      assert.include(secret.failure?.message, 'no target named "phone"')
      assert.include(secret.failure?.hint, 'mao pair')
      assert.notInclude(secret.output, 'sk-the-value')
      const typed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['drop', 'send', 'phone', '--secret'], stdin: '' })
      assert.isFalse(typed.success)
      assert.include(typed.failure?.hint, 'mao pair')
    }),
  )

  live('lists an empty inbox and names the way to pair a device when nothing is reachable', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* enabled(dirs.home)
      const list = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['drop', 'list', '--box', 'inbox'] })
      assert.isTrue(list.success, list.output)
      assert.include(list.stdout, 'the inbox holds no drops.')
      const targets = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['drop', 'targets'] })
      assert.isTrue(targets.success, targets.output)
      assert.include(targets.stdout, 'mao pair')
      const json = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['drop', 'list', '--box', 'outbox', '--json'] })
      assert.isTrue(json.success, json.output)
      assert.deepStrictEqual(JSON.parse(json.stdout), { drops: [] })
    }),
  )

  live('a name that matches nothing is refused with the candidates as its hint', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* enabled(dirs.home)
      const refused = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['drop', 'send', 'nobody', '-'], stdin: 'hello' })
      assert.isFalse(refused.success)
      assert.include(refused.failure?.message, 'no target named "nobody"')
      assert.include(refused.failure?.hint, 'pair a phone or a laptop with `mao pair`')
    }),
  )
})
