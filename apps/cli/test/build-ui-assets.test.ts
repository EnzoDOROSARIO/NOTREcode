import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { readUiFolders } from '../ui-assets.ts'

/** A checkout with four plugin packages: three carry views, one of them (`inbox`) the views of `web-push` too. */
const checkout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-ui-assets-' })
  for (const plugin of ['goals', 'inbox', 'plans', 'tracing']) {
    const directory = path.join(root, 'plugins', plugin)
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, 'package.json'), JSON.stringify({ name: `@notrecode/${plugin}` }))
    if (plugin === 'tracing') continue
    yield* fs.makeDirectory(path.join(directory, 'ui'))
    yield* fs.writeFileString(path.join(directory, 'ui', 'view.js'), `export const from = '${plugin}'`)
  }

  return root
})

describe('the plugin views a build embeds', () => {
  it.effect('a full build embeds the views of every plugin', () =>
    Effect.gen(function* () {
      const assets = yield* readUiFolders({ root: yield* checkout })
      assert.deepStrictEqual(Object.keys(assets.files), ['goals/view.js', 'inbox/view.js', 'plans/view.js', 'web-push/view.js'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Planted fault: drop `keep` in `readUiFolders`, and the build carries the views of plugins it does not ship.
  it.effect('a slim build embeds only the views of the plugins it ships, borrowed ones with their package', () =>
    Effect.gen(function* () {
      const root = yield* checkout
      const two = yield* readUiFolders({ root, keep: new Set(['@notrecode/goals', '@notrecode/tracing']) })
      assert.deepStrictEqual([Object.keys(two.files), two.count], [['goals/view.js'], 1])
      const inbox = yield* readUiFolders({ root, keep: new Set(['@notrecode/inbox']) })
      assert.deepStrictEqual(Object.keys(inbox.files), ['inbox/view.js', 'web-push/view.js'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
