import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Console, Effect } from 'effect'
import { build } from 'vite'
import { webViteConfig } from './vite-config.ts'

const packageDirectory = `${import.meta.dirname}/..`

export interface BuiltFile {
  readonly fileName: string
  readonly kind: 'asset' | 'chunk'
  readonly text: string
}

/**
 * The production build of the web UI, with the dev server's plugins. `write: false` keeps the output in memory, so a
 * test can read what would ship without touching `dist/`.
 */
export const buildWeb = Effect.fn('web build')(function* (options: { readonly write: boolean }) {
  const result = yield* Effect.promise(() =>
    build({ ...webViteConfig({ root: packageDirectory }), build: { outDir: 'dist', emptyOutDir: true, write: options.write } }),
  )
  const outputs = Array.isArray(result) ? result : 'output' in result ? [result] : []
  return outputs.flatMap(output =>
    output.output.map((file): BuiltFile =>
      file.type === 'asset'
        ? { fileName: file.fileName, kind: 'asset', text: typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source) }
        : { fileName: file.fileName, kind: 'chunk', text: file.code },
    ),
  )
})

if (import.meta.main) {
  buildWeb({ write: true }).pipe(
    Effect.flatMap(files => Console.log(files.map(file => `dist/${file.fileName} ${file.text.length} B`).join('\n'))),
    NodeRuntime.runMain,
  )
}
