/**
 * The minify setting the CLI bundle is built with, beside `build.ts` rather than inside it: `test/bundle-ascii.test.ts`
 * bundles a module with the same options and reads the emitted code, so the option a build ships is the option a test
 * checks instead of a copy that can drift.
 *
 * `codegen.asciiOnly` is what the hint rests on: a module's source text stays on the heap for as long as the module
 * lives, and a string with one non-ASCII character (`›` in the REPL's prompt, `·` in a table, `…` in a hint) makes the
 * whole module a UTF-16 string, two bytes per character. Escaped, `notre › ` is `(7 + 3 * 6) = 25` bytes instead of 12, and
 * that is the trade: a few incident backslash escapes against half the heap a non-ASCII chunk costs.
 *
 * The escapes are `\uXXXX`, so `RegExp.prototype.source` of a non-ASCII pattern changes with them: nothing in `packages/`
 * or `plugins/` reads `.source` off a regex, and this comment is the record of the check (rolldown 1.2.16
 * `CodegenOptions.asciiOnly` documents the same caveat).
 */
export const cliMinify = { compress: true, mangle: true, codegen: { asciiOnly: true } }
