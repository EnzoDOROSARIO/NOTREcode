import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { withInvocation } from '@notrecode/kernel/invocation'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { sharedInvite, sharedJoin, sharedDisconnect, sharedShare, sharedConnect } from '../src/contracts.ts'
import { sharedWorkPlugin } from '../src/plugin.ts'

it.effect('an agent cannot connect, disconnect, share or invite', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'work.db')
    yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([personOnlyPlugin, sharedWorkPlugin()])
      const target = { workspace: 'invented', address: 'https://work.example' }
      const calls: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
        kernel.invoke(sharedInvite, { name: 'sam' }),
        kernel.invoke(sharedJoin, {}),
        kernel.invoke(sharedDisconnect, {}),
        kernel.invoke(sharedConnect, { ...target, alias: 'secret:TEST' }),
        kernel.invoke(sharedShare, { ...target, version: 0, epoch: 'one', publicItems: [{ id: 'aaaa0001', title: 'One', text: 'Two' }] }),
      ]
      for (const call of calls) {
        const exit = yield* Effect.exit(call.pipe(withInvocation({ participant: { kind: 'agent', id: 'agent:test' }, scope: {}, correlationId: 'test' })))
        assert.include(JSON.stringify(exit), 'only a person may')
      }
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
