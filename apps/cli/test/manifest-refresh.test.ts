import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, makeKernel } from '@maocode/kernel'
import { toolsList } from '@maocode/mcp/contracts'
import { ConfigProvider, Effect, FileSystem, Path, Ref, type Scope } from 'effect'
import { exposedManifest } from '../src/exposed/manifest.ts'

// Building a kernel is a few hundred milliseconds of real work on a loaded machine; the assertions are on call counts.
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 30_000)

describe('exposed manifest refresh', () => {
  live('writes once, skips while the key and generation match, rewrites when the key changes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-manifest-' })
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      yield* fs.makeDirectory(home, { recursive: true })
      yield* fs.makeDirectory(project, { recursive: true })
      const calls = yield* Ref.make(0)
      const listing = definePlugin({
        id: 'listing',
        version: '1.0.0',
        operations: [toolsList],
        setup: Effect.succeed([
          contribute(toolsList).impl({
            name: 'count',
            run: () =>
              Effect.gen(function* () {
                yield* Ref.update(calls, current => current + 1)
                return { tools: [], resources: [] }
              }),
          }),
        ]),
      })
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([listing])
        // No manifest yet: one write.
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 1)
        // Same key, same generation: nothing to rebuild.
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 1)
        // A config edit changes the signature: rebuild once, then skip again.
        yield* fs.writeFileString(path.join(home, 'config.json'), '{}')
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 2)
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 2)
      }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, MAOCODE_HOME: home, MAOCODE_PROJECT: project } }))))
    }),
  )
})
