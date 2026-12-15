import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, FileSystem } from 'effect'
import { artifactsGet, artifactsPut } from '../src/contracts.ts'
import { alice, artifactsKernel, scratch } from './harness.ts'

describe('artifact bytes integrity', () => {
  it.live('reading bytes whose blob was changed under the store fails with their hash instead of serving them', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const kernel = yield* artifactsKernel({ scratch: dir })
      const put = yield* kernel.invoke(artifactsPut, { text: 'trusted bytes' })
      const intact = yield* kernel.invoke(artifactsGet, { id: put.id, include: 'text' })
      assert.strictEqual(intact.text, 'trusted bytes')
      const hex = put.id.slice('sha256:'.length)
      const blob = dir.join('artifacts', 'sha256', hex.slice(0, 2), hex)
      yield* fs.writeFile(blob, new TextEncoder().encode('tampered bytes'))
      const corrupted = yield* Effect.result(kernel.invoke(artifactsGet, { id: put.id, include: 'text' }))
      assert.strictEqual(corrupted._tag, 'Failure', 'bytes that no longer hash to the artifact id are refused')
      assert.include(JSON.stringify(corrupted), 'no longer match their hash')
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
