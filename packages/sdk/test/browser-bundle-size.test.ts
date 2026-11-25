import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { rolldown } from 'rolldown'

/**
 * What a page that imports `@maocode/sdk/client` downloads, minified and gzipped (README, "Browser bundle"). Measured
 * 2026-11-24: 188 522 B minified, 60 424 B gzip; it was 91 092 B gzip while the contracts reached the runs machine and
 * XState. The headroom is for ordinary growth: a jump means a server module or a state machine got into a contract.
 */
const budgetGzipBytes = 73_000

// Raised from 70 000 on 2026-11-25 (VT12): transport protocol 2 refuses a call whose operation contract drifted from the
// server's, which needs the operation's contract fingerprint (Schema.toJsonSchemaDocument + SHA-256) in the client.
// Measured: 64 033 B gzip without the fingerprints, 70 557 B with them. Lazy-loading them was tried: rolldown moves the
// shared Schema modules into a second initial chunk, 71 862 B in total, so the import stays static.
//
// Raised from 72 000 on 2026-11-26 (threads purge and auto-archive): three operations (threads.purgeable, threads.purge,
// threads.housekeeping) add their ids and contract fingerprints to the generated registry the client carries. Measured:
// 71 941 B gzip on main@origin before them, 72 100 B after; the fingerprints are hashes and cannot be lazy-loaded for the
// reason above, so the entry itself grows.

const gzipBytes = (text: string) =>
  Effect.promise(() => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).pipe(
    Effect.map(buffer => buffer.byteLength),
  )

const bundleClient = Effect.acquireUseRelease(
  Effect.promise(() =>
    rolldown({
      input: `${import.meta.dirname}/../src/remote.ts`,
      platform: 'browser',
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
        const chunks = built.output.flatMap(file => (file.type === 'chunk' ? [file] : []))
        assert.strictEqual(chunks.length, 1, 'the client is one chunk')
        const [chunk] = chunks
        if (chunk === undefined) return assert.fail('the bundler emitted no chunk')
        const modules = Object.keys(chunk.modules)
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
