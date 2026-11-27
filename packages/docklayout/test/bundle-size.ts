import { css } from '@maocode/design'
import { Effect } from 'effect'
import { build } from 'vite'
import { yumcssExtractVite } from 'yumcss/vite'
import { pureCalls } from './demo/vite.ts'

/**
 * What the layout adds to a page, gzip: the eager declaration (what the shell's entry chunk carries) and the lazy
 * body (fetched after boot). Effect, Foldkit and XState are external, as they are in the shell's `vendor` chunk; a
 * build entry imports exactly what a shell imports at boot.
 */
/**
 * Measured 2026-11-25 (`node packages/docklayout/test/print-bundle-size.ts`): eager 4 374 B gz, body 10 910 B gz; later
 * that day 12 192 B gz with live tab titles, the strip's SVG glyphs (replacing ▾ ◫ ⋯ ×) and `replace` opening
 * (retargetPanel). The body is lazy (after first paint), so the budget moved to 12 600 instead of splitting it further.
 * 2026-11-25 (h-design-2): eager 4 564 B gz, body 13 207 B gz with the group menu's Layouts section (presets list,
 * save form, reset: +1 015 B gz). The preset calls moved to their own lazy chunk (`preset-calls.ts`, 409 B gz) to keep
 * the eager part under 4 600; the menu's markup stays in the body, which loads after first paint: budget 13 400.
 * Then 13 439 B gz with init Commands for hosted bodies (`StartedBody`: a plugin module loads its data when it starts,
 * +232 B gz): budget 13 600.
 */
/**
 * 2026-11-25 (h-web-shell): docks (side areas, user feedback items 4–5): eager 4 820 B gz (the `Dock` Schema in the
 * Model, four Messages: budget 5 000), body 16 209 B gz (+2 770: the rail, the dock list and its menu and resize
 * handle, dock drops, `toggleDock` / `resizeDock`, opening into the main area from a focused dock). The web shell draws
 * a dock on its first frame after the body loads, so splitting the dock view into another chunk would only add a
 * round trip: budget 16 400.
 */
/**
 * 2026-11-25 (panel-nav): phone close-back and zen mode, both user-requested features with no lazy split (the phone
 * switcher and the zen view are the same view.ts, and the `recent` list plus `zen` live in the eager Model). Measured
 * with `node packages/docklayout/test/print-bundle-size.ts` in that order: base 16 334 B gz, +`recent` list and
 * close-back 16 439 B gz, +zen mode 16 869 B gz (eager 4 871 B gz, still under its 5 000). The lazy-body budget moves
 * to 17 200: the measured 16 869 plus ~300 B of headroom, rounded up to 100.
 */

/**
 * 2026-11-27 (plugin-ui chunk D): `UiSource.Island` (a plugin's Effect UI view, loaded from its `./ui/*` export) and the
 * `Body.panelRequest` seam (a hosted body turns its own event into layout navigation). Measured with
 * `node packages/docklayout/test/print-bundle-size.ts`: base 17 187 B gz, with both 17 264 B gz (+77 B), over the
 * 17 200 budget. The budget is not raised: the same change trimmed the body back to 17 106 B gz (before 17 264, after
 * 17 106) and the cap stays 17 200, ~94 B of headroom. The eager part is unchanged at 4 860 B gz.
 */
export const layoutBudgets = { eagerGzipBytes: 5_000, bodyGzipBytes: 17_200 } as const

const gzipBytes = (text: string) =>
  Effect.promise(() => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).pipe(
    Effect.map(buffer => buffer.byteLength),
  )

/** The eager chunks gzipped as one text: in the shell they land in its entry chunk, compressed together. */
export const eagerGzip = (chunks: ReadonlyArray<{ readonly eager: boolean; readonly code: string }>) =>
  gzipBytes(
    chunks
      .filter(chunk => chunk.eager)
      .map(chunk => chunk.code)
      .join('\n'),
  )

export const measureLayout = Effect.fn('layout bundle measure')(function* (options: { readonly entry: string }) {
  const result = yield* Effect.promise(() =>
    build({
      configFile: false,
      logLevel: 'silent',
      // The shell's build folds every css() call into its stylesheet; without the extractor the preset would ship.
      plugins: [yumcssExtractVite(css)],
      build: {
        write: false,
        minify: true,
        lib: { entry: options.entry, formats: ['es'], fileName: 'eager' },
        rolldownOptions: {
          external: id => /^(effect|foldkit|foldkit-bundle|xstate|@effect\/|yumcss)(\/|$)/.test(id),
          // @maocode/design only builds values (the css instance and its preset); once every call is folded nothing reads it.
          treeshake: { manualPureFunctions: pureCalls, moduleSideEffects: id => !id.includes('/packages/design/') },
        },
      },
    }),
  )
  const outputs = Array.isArray(result) ? result : 'output' in result ? [result] : []
  const chunks = outputs.flatMap(output => output.output.flatMap(file => (file.type === 'chunk' ? [file] : [])))
  // Eager: the entry and every chunk it imports statically, as the browser fetches them before the first render.
  const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  const eager = new Set<string>()
  const visit = (name: string): void => {
    if (eager.has(name)) return
    eager.add(name)
    for (const imported of byName.get(name)?.imports ?? []) visit(imported)
  }
  for (const chunk of chunks) if (chunk.isEntry) visit(chunk.fileName)
  return yield* Effect.forEach(chunks, chunk =>
    gzipBytes(chunk.code).pipe(
      Effect.map(gzip => ({
        fileName: chunk.fileName,
        eager: eager.has(chunk.fileName),
        bytes: chunk.code.length,
        gzipBytes: gzip,
        code: chunk.code,
        modules: Object.keys(chunk.modules).map(id => id.replace(/^.*\/packages\/docklayout\//, '')),
      })),
    ),
  )
})
