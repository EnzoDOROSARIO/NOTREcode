/**
 * A workspace package directory (`packages/*`, `plugins/*`) or a published `@maocode/*` package.
 */
const maocodePackage = /[\\/](?:packages|plugins)[\\/]|[\\/]node_modules[\\/]@maocode[\\/]/

/**
 * `@maocode/transport`'s barrel re-exports `serve`, which statically imports `node:http`. Maocode packages have no
 * top-level side effects, so marking them side-effect-free lets rolldown drop every unused export — which is what keeps
 * `node:` out of a workerd bundle. Everything else (Effect, alchemy, rolldown helpers) keeps its declared side effects.
 *
 * Used by `src/build-worker.ts` (the local workerd bundle) and `alchemy.cloudflare.ts` (the deployed bundle), so both
 * produce the same module graph.
 */
export const keepSideEffects = (id: string) => !maocodePackage.test(id)
