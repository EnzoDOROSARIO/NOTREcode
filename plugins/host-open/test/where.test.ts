import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { ContextCards } from '@maocode/runtime-contracts/context-cards'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import { hostWhere } from '../src/contracts.ts'
import { whereCard } from '../src/ui-metadata.ts'
import { makeHostOpenPlugin } from '@maocode/host-open'

/**
 * `host.where`: the context column's Where card (owner round 39, t3code's machine row and Open in editor). It names the
 * thread's folder as `host.open` would open it and the editor a bare Open in editor uses, and starts nothing.
 */
describe('host.where', () => {
  it.effect("names the thread's folder and the editor Open in editor would use, which the Where card draws", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'host-where-root-' })
      const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'host-where-bin-' })
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'host-where-home-' })
      yield* fs.writeFileString(path.join(bin, 'zed'), '#!/bin/sh\nexit 0\n')
      yield* fs.chmod(path.join(bin, 'zed'), 0o755)
      const kernel = yield* makeKernel([makeHostOpenPlugin({ home, applicationsDirs: [], cacheMillis: 0 }), toolsCorePlugin()], {}).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Workspace.layer(root),
            ShellJobs.layer,
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: { PATH: bin, HOME: home } })),
          ),
        ),
      )
      const where = yield* kernel.invoke(hostWhere, { thread: 't1' })
      assert.strictEqual(where.folder, root)
      assert.strictEqual(where.name, path.basename(root))
      assert.strictEqual(where.editor, 'Zed')
      const card = ContextCards.view({ card: whereCard, answer: where, threadId: 't1' })
      assert.deepStrictEqual(
        card?.facts.find(fact => fact.label === 'Folder'),
        { label: 'Folder', value: path.basename(root), icon: 'folder' },
      )
      assert.deepStrictEqual(
        card?.actions.map(action => [action.command, action.input]),
        [['page.hostopen.open', {}]],
      )
      assert.strictEqual(card?.needs, null, 'where a thread runs never needs the person')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
