import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Every `node:*` import in the repository, each at an adapter with no Effect equivalent. Adding a line here is a review
 * decision: prefer an Effect platform service.
 */
const adapters = [
  // `NodeHttpServer.make` needs the `node:http` server factory; every Node HTTP server binds through `makeNodeHttpServer`.
  "packages/transport/src/node-server.ts: from 'node:http",
  // The codemode sandbox child: TypeScript stripping and V8 contexts exist only as Node built-ins.
  "plugins/codemode/src/sandbox-runner.ts: from 'node:module",
  "plugins/codemode/src/sandbox-runner.ts: from 'node:vm",
]

const sourceFile = /\.(?:[cm]?[jt]s|tsx)$/u
// Static imports and re-exports, dynamic `import()` and `require()`, also inside template strings that become child scripts.
const nodeSpecifier = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]node:[\w/]+/gu

describe('node:* imports', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('appear only at the listed adapters', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
        const files = (yield* fs.glob('**/*', { root, exclude: ['**/node_modules', '**/dist', 'tooling/antislop', 'poc/*/.venv'] })).filter(file =>
          sourceFile.test(file),
        )
        const found = yield* Effect.forEach(
          // This file names the allowed imports itself.
          files.filter(file => file !== 'packages/transport/test/no-node-imports.test.ts'),
          file => Effect.map(fs.readFileString(path.join(root, file)), text => Array.from(text.matchAll(nodeSpecifier), match => `${file}: ${match[0]}`)),
          { concurrency: 32 },
        )
        assert.isAbove(files.length, 100, 'the scan reached the workspace sources')
        assert.deepStrictEqual(found.flat(), adapters)
      }),
    )
  })
})
