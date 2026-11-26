/**
 * Specifiers a bundle must leave as runtime imports instead of embedding: the CLI binary, and the TUI bundle
 * (`apps/tui/bench/bundle.ts`) that loads the same runtime.
 *
 * `bun:sqlite` is Bun's own module: the Node bundle never loads it, only the Bun-compiled binary does.
 *
 * `@number0/iroh` is a native addon. Its `index.js` requires the platform package whose `main` is the `.node` file
 * (`require('@number0/iroh-darwin-arm64')` and so on), and a JS bundler cannot parse those bytes: rolldown stops with
 * `[UNLOADABLE_DEPENDENCY] ... stream did not contain valid UTF-8`, which failed the Linux release build because pnpm
 * installs that platform's prebuild there. Bun cannot embed a `.node` file either. Keeping the addon external leaves
 * `plugins/carrier-iroh/src/native.ts`'s `import('@number0/iroh')` as a runtime specifier, so a release binary without the
 * binding next to it reports `IrohUnavailable` (and its hint) instead of failing the build or the whole CLI.
 */
export const bundleExternals: ReadonlyArray<string | RegExp> = ['bun:sqlite', /^@number0\/iroh(?:-[a-z0-9-]+)?$/u]
