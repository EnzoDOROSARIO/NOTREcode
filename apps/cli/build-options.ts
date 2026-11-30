/**
 * The minify setting the CLI bundle is built with, beside `build.ts` rather than inside it: `test/bundle-ascii.test.ts`
 * bundles a module with the same options and reads the emitted code, so the option a build ships is the option a test
 * checks instead of a copy that can drift.
 */
export const cliMinify = true
