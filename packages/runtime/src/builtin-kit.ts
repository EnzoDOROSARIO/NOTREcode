/**
 * The leaf a plugin's own built-in entry imports: `builtin` and the types it needs.
 *
 * A plugin package that carries its entry (`./builtin`) is imported by `packages/runtime/src/builtin-entries.gen.ts`, so
 * it cannot import the runtime root back: `@notrecode/runtime` evaluates the generated table at boot. This subpath names
 * only `builtin.ts`, which keeps a plugin's entry module outside that edge.
 */
export { builtin } from './builtin.ts'
export type { BuiltinPlugin } from './builtins.ts'
