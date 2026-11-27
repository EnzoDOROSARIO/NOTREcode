import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { rolldown } from 'rolldown'

/**
 * What a page that imports `@maocode/sdk/client` downloads, minified and gzipped (README, "Browser bundle"). Measured
 * 2026-11-24: 188 522 B minified, 60 424 B gzip; it was 91 092 B gzip while the contracts reached the runs machine and
 * XState. The headroom is for ordinary growth: a jump means a server module or a state machine got into a contract.
 */
const budgetGzipBytes = 73_000

const gzipBytes = (text: string) =>
  Effect.promise(() => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).pipe(
    Effect.map(buffer => buffer.byteLength),
  )

const bundleClient = Effect.acquireUseRelease(
  Effect.promise(() =>
    rolldown({
      input: `${import.meta.dirname}/../src/remote.ts`,
      platform: 'browser',
      // A page entry can share its bundled Effect runtime with deferred chunks, without a separate initial façade.
      preserveEntrySignatures: 'allow-extension',
      resolve: { conditionNames: ['browser', 'import', 'module', 'default'] },
      logLevel: 'silent',
    }),
  ),
  bundle => Effect.promise(() => bundle.generate({ format: 'esm', minify: true })),
  bundle => Effect.promise(() => bundle.close()),
)

describe('@maocode/sdk/client browser bundle', () => {
  it.effect(
    'stays under its gzip budget, without XState',
    () =>
      Effect.gen(function* () {
        const built = yield* bundleClient
        const chunks = built.output.filter(file => file.type === 'chunk')
        const [chunk] = chunks.filter(file => file.isEntry)
        if (chunk === undefined) return assert.fail('the bundler emitted no entry')
        assert.deepStrictEqual(chunk.imports, [], 'the client is one initial chunk')
        assert.deepStrictEqual(
          Object.keys(chunk.modules).filter(id => /\/(toJsonSchemaDocument\.js|contract-documents\.ts|sha256\.ts)$/u.test(id)),
          [],
          'the contract compiler and SHA-256 fallback stay deferred',
        )
        const modules = chunks.flatMap(file => Object.keys(file.modules))
        assert.deepStrictEqual(
          modules.filter(id => id.includes('/node_modules/xstate/') || id.endsWith('/run-machine.ts')),
          [],
          'a contract imports the runs machine: import its Schemas from run-schemas.ts',
        )
        const gzip = yield* gzipBytes(chunk.code)
        assert.isAtMost(
          gzip,
          budgetGzipBytes,
          `the client is ${gzip} B gzip, over its ${budgetGzipBytes} B budget: find the module that got in among the chunk's modules before raising it`,
        )
      }),
    // A real rolldown build of the client and every contract it imports; ~1 s on an M-series laptop.
    15_000,
  )
})
