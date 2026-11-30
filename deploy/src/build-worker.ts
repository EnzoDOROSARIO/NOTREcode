import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { build } from 'rolldown'
import { keepSideEffects } from './bundle.ts'

const Fingerprint = Schema.Tuple([Schema.String, Schema.Number, Schema.Number])
type Fingerprint = typeof Fingerprint.Type
const Manifest = Schema.Struct({ minify: Schema.Boolean, bundle: Fingerprint, inputs: Schema.Array(Fingerprint) })
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))
const encodeManifest = Schema.encodeSync(Schema.fromJsonString(Manifest))

const paths = Effect.gen(function* () {
  const path = yield* Path.Path
  const local = (relative: string) => path.fromFileUrl(new URL(relative, import.meta.url))
  return { bundle: yield* local('../dist/worker.js'), manifest: yield* local('../dist/worker.inputs.json'), entry: yield* local('./worker.ts') }
})

/** The three files one build reads and writes: the entry module, the bundle, and the manifest recording what it came from. */
interface Locations {
  readonly entry: string
  readonly file: string
  /** `undefined` for a bundle outside `dist`: a `--out` build records no manifest and is never reused. */
  readonly manifest: string | undefined
}

/**
 * Where a build reads and writes. The defaults are the checkout's own `dist/`, which the workerd tests and the deploy
 * use; a caller may place the whole set under a scratch directory instead, and then only that directory is touched.
 */
const locations = (overrides: { readonly entry?: string | undefined; readonly file?: string | undefined; readonly manifest?: string | undefined }) =>
  Effect.map(paths, defaults => {
    const file = overrides.file ?? defaults.bundle
    return {
      entry: overrides.entry ?? defaults.entry,
      file,
      manifest: overrides.manifest ?? (file === defaults.bundle ? defaults.manifest : undefined),
    } satisfies Locations
  })

const fingerprint = (file: string): Effect.Effect<Fingerprint | undefined, never, FileSystem.FileSystem> =>
  // Rolldown's own virtual modules (`\0rolldown/runtime.js`) have no file to stat.
  file.startsWith('\0')
    ? Effect.succeed(undefined)
    : Effect.gen(function* () {
        const info = yield* (yield* FileSystem.FileSystem).stat(file)
        const fresh: Fingerprint = [
          file,
          Option.getOrElse(
            Option.map(info.mtime, date => date.getTime()),
            () => 0,
          ),
          Number(info.size),
        ]
        return fresh
      }).pipe(Effect.orElseSucceed(() => undefined))

const gzipLength = (bytes: Uint8Array) =>
  Effect.promise(
    async () => (await new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).byteLength,
  )

const sizes = Effect.fn('worker sizes')(function* (file: string) {
  const bytes = yield* (yield* FileSystem.FileSystem).readFile(file)
  return { path: file, bytes: bytes.length, gzipBytes: yield* gzipLength(bytes) }
})

/** Bundles one ESM file for workerd and reports its retained modules and external imports. */
export const bundleWorker = Effect.fn('worker bundle')(function* (options: { readonly minify: boolean; readonly entry: string; readonly file: string }) {
  const output = yield* Effect.promise(() =>
    build({
      input: options.entry,
      platform: 'neutral',
      resolve: { conditionNames: ['workerd', 'worker', 'browser', 'import', 'default'] },
      external: [/^cloudflare:/, /^node:/],
      treeshake: { moduleSideEffects: keepSideEffects },
      output: { file: options.file, format: 'esm', minify: options.minify, codeSplitting: false },
      logLevel: 'warn',
    }),
  )
  const chunks = output.output.filter(chunk => chunk.type === 'chunk')
  return {
    moduleIds: chunks.flatMap(chunk => chunk.moduleIds),
    imports: chunks.flatMap(chunk => [...chunk.imports, ...chunk.dynamicImports]),
  }
})

const buildWorker = Effect.fn('worker build')(function* (options: {
  readonly minify: boolean
  readonly entry?: string | undefined
  readonly file?: string | undefined
  readonly manifest?: string | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const where = yield* locations(options)
  const started = performance.now()
  const bundleGraph = yield* bundleWorker({ entry: where.entry, file: where.file, minify: options.minify })
  const milliseconds = Math.round(performance.now() - started)
  const inputs = (yield* Effect.forEach(bundleGraph.moduleIds, fingerprint, { concurrency: 'unbounded' })).filter(input => input !== undefined)
  const bundle = yield* fingerprint(where.file)
  if (bundle === undefined) return yield* Effect.die(new Error(`rolldown reported success but wrote no ${where.file}`))
  if (where.manifest !== undefined) yield* fs.writeFileString(where.manifest, encodeManifest({ minify: options.minify, bundle, inputs }))
  return { ...(yield* sizes(where.file)), milliseconds, reused: false }
})

const isFresh = Effect.fn('worker freshness')(function* (minify: boolean, where: Locations) {
  if (where.manifest === undefined) return false
  const manifest = yield* (yield* FileSystem.FileSystem).readFileString(where.manifest).pipe(Effect.flatMap(decodeManifest), Effect.option)
  if (Option.isNone(manifest) || manifest.value.minify !== minify) return false
  const unchanged = yield* Effect.forEach(
    [manifest.value.bundle, ...manifest.value.inputs],
    ([file, mtimeMs, size]) => Effect.map(fingerprint(file), current => current !== undefined && current[1] === mtimeMs && current[2] === size),
    { concurrency: 'unbounded' },
  )
  return unchanged.every(Boolean)
})

/**
 * The bundle from the last build when none of the modules it was built from changed (path, mtime and size of every
 * module rolldown reported, and of the bundle itself), otherwise a fresh build. An edit to any input, or a new import
 * (which edits an input), rebuilds.
 */
export const ensureWorker = Effect.fn('worker ensure')(function* (options: {
  readonly minify: boolean
  readonly entry?: string | undefined
  readonly file?: string | undefined
  readonly manifest?: string | undefined
}) {
  const where = yield* locations(options)
  if (!(yield* isFresh(options.minify, where))) return yield* buildWorker(options)
  return { ...(yield* sizes(where.file)), milliseconds: 0, reused: true }
})

if (import.meta.main) {
  Effect.gen(function* () {
    const argv = yield* (yield* Stdio.Stdio).args
    const out = argv.indexOf('--out')
    yield* Console.log(yield* buildWorker({ minify: argv.includes('--minify'), file: out === -1 ? undefined : argv[out + 1] }))
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
}
