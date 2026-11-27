/**
 * Placeholder for the setup app's embedded build: `apps/cli/build.ts` replaces this module with the map it read from
 * `apps/setup/dist` (`apps/cli/setup-assets.ts`), so a built binary serves the setup flow without a checkout. `null` in
 * the sources: `mao setup --web` then falls back to `apps/setup/dist` on disk, then to the docs profile builder.
 */
export const embeddedSetupAssets: Record<string, string> | null = null
