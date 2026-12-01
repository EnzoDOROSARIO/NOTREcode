/**
 * Placeholder for the catalog projection a `mao` artifact carries: `apps/cli/build.ts` replaces this module with the
 * text it read from `docs/site/src/generated/catalog-projection.json`, so a release binary answers
 * `mao plugins discover` with no checkout beside it.
 *
 * `null` in the sources means a source run, which reads the projection `node --run docs:build` wrote in this checkout.
 * A build that embedded none (no projection on disk, and not a release) exports `{ text: null }` instead: `null` and
 * `{ text: null }` are two different answers, so Discover never points an installed binary at a checkout it does not
 * have (`plugins/plugin-manager/src/cli/discover.ts`, `catalogOf`).
 */
export const embeddedCatalog: { readonly text: string | null } | null = null
