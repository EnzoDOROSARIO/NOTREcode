import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Console, Effect } from 'effect'
import { build } from 'vite'
import { webViteConfig } from './vite-config.ts'

const packageDirectory = `${import.meta.dirname}/..`

interface BuiltAsset {
  readonly fileName: string
  readonly kind: 'asset'
  readonly text: string
}

/** A JavaScript chunk, with what decides when the page loads it and which modules it holds. */
export interface BuiltChunk {
  readonly fileName: string
  readonly kind: 'chunk'
  readonly text: string
  readonly isEntry: boolean
  /** Loaded by an `import()`, not with the page. */
  readonly isDynamicEntry: boolean
  /** The chunks this one imports statically: the page loads them with it. */
  readonly imports: ReadonlyArray<string>
  /** Each module's id and its rendered length before minification. */
  readonly modules: ReadonlyArray<{ readonly id: string; readonly renderedBytes: number }>
}

export type BuiltFile = BuiltAsset | BuiltChunk

/**
 * The production build of the web UI, with the dev server's plugins. `write: false` keeps the output in memory, so a
 * test can read what would ship without touching `dist/`.
 *
 * "Production" is pinned for the build's own run: Vite decides `isProduction` from `process.env.NODE_ENV` (it ignores
 * `mode` for it), and a test runner sets that to `test`. A build under `test` is not the artifact anyone downloads, and
 * it is bigger rather than smaller: measured 2026-11-30 on this commit, the chunk text is 3 406 325 B against
 * 3 235 106 B in one extra chunk, because xstate picks its `development` build and `@effect/ui-devtools` stays in the
 * graph — which `test/bundle-budget.test.ts` fails on. The script, the budget test and the CLI's embedded assets now
 * measure the same artifact, whichever process runs the build.
 *
 * `outDir` writes somewhere other than `apps/web/dist`, which is what `tooling/cache/build-bundle.ts` restores into: a
 * staging directory nobody else reads, so a cached build and the shared `dist/` never race. The path is resolved by Vite
 * against the app's root, like `dist` is.
 */
export const buildWeb = Effect.fn('web build')(function* (options: {
  readonly write: boolean
  readonly outDir?: string | undefined
  /** `false` keeps names, for a CPU profile of the built page (`bench/web-frame`); the shipped build is minified. */
  readonly minify?: boolean
}) {
  const config = webViteConfig({ root: packageDirectory })
  const result = yield* Effect.promise(async () => {
    const previous = globalThis.process.env['NODE_ENV']
    globalThis.process.env['NODE_ENV'] = 'production'
    try {
      return await build({
        ...config,
        build: {
          ...config.build,
          outDir: options.outDir ?? 'dist',
          emptyOutDir: true,
          write: options.write,
          // `true` is Vite's default minifier (`oxc`).
          minify: options.minify ?? true,
        },
      })
    } finally {
      if (previous === undefined) delete globalThis.process.env['NODE_ENV']
      else globalThis.process.env['NODE_ENV'] = previous
    }
  })
  const outputs = Array.isArray(result) ? result : 'output' in result ? [result] : []
  return outputs.flatMap(output =>
    output.output.map((file): BuiltFile =>
      file.type === 'asset'
        ? { fileName: file.fileName, kind: 'asset', text: typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source) }
        : {
            fileName: file.fileName,
            kind: 'chunk',
            text: file.code,
            isEntry: file.isEntry,
            isDynamicEntry: file.isDynamicEntry,
            imports: file.imports,
            modules: Object.entries(file.modules).map(([id, module]) => ({ id, renderedBytes: module.renderedLength })),
          },
    ),
  )
})

/** `--out-dir <directory>`, or `dist/` under the app: a flag without a value refuses instead of building elsewhere. */
const outDirFlag = () => {
  const args = globalThis.process.argv
  const at = args.indexOf('--out-dir')
  return { present: at !== -1, value: at === -1 ? undefined : args[at + 1] }
}

if (import.meta.main) {
  const flag = outDirFlag()
  if (flag.present && (flag.value === undefined || flag.value === '')) {
    globalThis.process.exitCode = 1
    Console.error('hint: --out-dir needs a directory to build into, e.g. node apps/web/src/build.ts --out-dir /tmp/web-build').pipe(NodeRuntime.runMain)
  } else {
    buildWeb(flag.value === undefined ? { write: true } : { write: true, outDir: flag.value }).pipe(
      Effect.flatMap(files => Console.log(files.map(file => `${flag.value ?? 'dist'}/${file.fileName} ${file.text.length} B`).join('\n'))),
      NodeRuntime.runMain,
    )
  }
}
