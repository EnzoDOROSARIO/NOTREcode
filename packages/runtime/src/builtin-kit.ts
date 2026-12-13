/**
 * The leaf a plugin's own built-in entry imports: `builtin` and the types it needs.
 *
 * A plugin package that carries its entry (`./builtin`) is imported by the runtime at boot (`distribution-entries.ts`), so
 * importing the runtime root back would load the whole runtime into every entry module. This subpath names only
 * `builtin.ts`, which keeps a plugin's entry module a leaf.
 */
export { builtin } from './builtin.ts'
export type { BuiltinPlugin } from './builtins.ts'
