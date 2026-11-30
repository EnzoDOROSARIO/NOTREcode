// oxlint-disable-next-line no-restricted-imports -- `module.enableCompileCache` has no Effect equivalent: it is the runtime's own V8 compile cache, and no Effect service compiles a module.
import { enableCompileCache as enableNodeCompileCache } from 'node:module'

/**
 * Turns Node's module compile cache on for this process, storing it under `options.directory`.
 *
 * From a source checkout Node strips TypeScript (amaro, compiled to wasm) and compiles every module on every run: 678 ms
 * of strip in a `threads list`, 1 180 ms in a `mao tui`. The cache keeps the compiled bytes on disk, keyed by each file's
 * content hash, so the second run strips nothing and compiles almost nothing, and an edited file simply misses. Nothing
 * here adds a key of its own: a cache entry must never outlive the source it came from.
 *
 * Measured on the sources of this checkout (Linux x86-64, 12 cores, Node 24.21.0, load 16.3–19.2, A/B interleaved, the
 * cached side primed once): `mao --help` 1 095 → 804 ms and `mao threads list` 4 095 → 3 023 ms, while `mao --version`
 * stays 318 → 315 ms because it loads nothing. Profiled (`node --cpu-prof`), `--help` went 1 265 samples to 833 and the
 * strip-and-compile frame `compileSourceTextModule` 141 samples of self time to 38; the 4 `stripTypeScriptModuleTypes`
 * samples left are the entry's own modules, compiled before the cache is on.
 *
 * It only covers modules compiled after the call, so an entry point calls it before it loads its first chunk
 * (`apps/cli/src/main.ts`). Everything about it is best effort, which is why a failure is swallowed: a read-only home, a
 * full disk or a runtime without the API leaves the process exactly as slow as it was, never broken.
 *
 * Bun compiles its own way and has no such cache; a caller skips this there.
 */
export const enableCompileCache = (options: { readonly directory: string }): void => {
  try {
    // Node reports a directory it refused to use in `status`, and throws only for an argument it cannot read.
    enableNodeCompileCache({ directory: options.directory })
  } catch {
    return
  }
}
