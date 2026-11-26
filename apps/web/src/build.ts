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
 * `mode` for it), and a test runner sets that to `test`. Under Vitest the build kept Foldkit's dev-only styles in the
 * vendor chunk (measured +735 B gz of initial), so the budget test measured a bundle no one downloads. The script, the
 * budget test and the CLI's embedded assets now measure the same artifact, whichever process runs the build.
 */
export const buildWeb = Effect.fn('web build')(function* (options: { readonly write: boolean }) {
  const config = webViteConfig({ root: packageDirectory })
  const result = yield* Effect.promise(async () => {
    const previous = globalThis.process.env['NODE_ENV']
    globalThis.process.env['NODE_ENV'] = 'production'
    try {
      return await build({ ...config, build: { ...config.build, outDir: 'dist', emptyOutDir: true, write: options.write } })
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

if (import.meta.main) {
  buildWeb({ write: true }).pipe(
    Effect.flatMap(files => Console.log(files.map(file => `dist/${file.fileName} ${file.text.length} B`).join('\n'))),
    NodeRuntime.runMain,
  )
}
