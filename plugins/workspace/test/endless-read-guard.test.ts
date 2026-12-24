import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { shellGuard } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Layer } from 'effect'
import { endlessReadGuardContributions, endlessReadOf } from '../src/endless-read-guard.ts'

describe('endlessReadOf', () => {
  it('names a line read from /dev/zero, alone or inside a loop', () => {
    assert.strictEqual(endlessReadOf('read -t 8 < /dev/zero'), 'read -t 8 < /dev/zero')
    assert.strictEqual(endlessReadOf('read -t 1 </dev/zero 2>/dev/null; ls'), 'read -t 1 </dev/zero 2>/dev/null')
    assert.strictEqual(
      endlessReadOf('for i in {1..45}; do grep -q done log && break; read -t 1 < /dev/zero 2>/dev/null; done'),
      'read -t 1 < /dev/zero 2>/dev/null',
    )
    assert.strictEqual(endlessReadOf('while ! test -f out; do read -t 5 < /dev/zero; done'), 'do read -t 5 < /dev/zero')
    assert.strictEqual(endlessReadOf('(read -t 5 < /dev/zero)'), 'read -t 5 < /dev/zero)')
  })

  it('allows reads that end and commands that only mention the device', () => {
    assert.strictEqual(endlessReadOf('while read -r line; do echo "$line"; done < files.txt'), undefined)
    assert.strictEqual(endlessReadOf('read -k 1 < /dev/zero'), undefined)
    assert.strictEqual(endlessReadOf('head -c 16 < /dev/zero | xxd'), undefined)
    assert.strictEqual(endlessReadOf('grep -rn "read -t 8 < /dev/zero" plugins'), undefined)
  })
})

it.effect("a launched agent's own shell tool is refused the endless read and told how to wait", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'endless-read-guard-' })
      const guard = definePlugin({ id: 'endless-read-guard', version: '1.0.0', setup: Effect.succeed(endlessReadGuardContributions) })
      const kernel = yield* makeKernel([toolsCorePlugin(), guard]).pipe(Effect.provide(Layer.merge(Workspace.layer(root), ShellJobs.layer)))
      const claim = (command: string) =>
        kernel.invoke(shellGuard, { _tag: 'Claim', key: command, command, cwd: root }).pipe(withInvocation(human('alice', { scope: { thread: 'g1' } })))

      const refused = yield* Effect.flip(claim('read -t 8 < /dev/zero'))
      assert.strictEqual(refused._tag, 'OperationDenied')
      assert.include(refused._tag === 'OperationDenied' ? refused.reason : '', 'test:remote -- wait')
      assert.strictEqual((yield* claim('read -r line < notes.txt'))._tag, 'Allowed')
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
)
