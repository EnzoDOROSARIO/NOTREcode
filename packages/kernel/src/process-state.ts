declare global {
  // oxlint-disable-next-line no-var -- the registry every copy of this module reaches by name; no module copy may own it
  var __notrecodeProcessState: Map<string, unknown> | undefined
}

/**
 * Where every copy of a module finds its process state: a global, so a second copy of this module (a local plugin whose
 * module graph inlines the kernel) reaches the same registry too.
 */
const registry = (): Map<string, unknown> => (globalThis.__notrecodeProcessState ??= new Map())

/**
 * State a plugin module keeps for the life of the process, whichever copy of the module asks for it.
 *
 * `notre serve` reloads a built-in plugin by importing its files afresh (`packages/runtime/src/hot-plugins.ts`). A
 * module-level `new Map()` starts empty in the fresh copy, while the copy Node loaded at boot (the one another package
 * imports by name, the one a pinned run still executes) keeps the old one: two registries, each half right. A value made
 * here is made once per key and handed to every copy, like Vite's `import.meta.hot.data`, without a dispose step: the
 * state outlives the code that reads it, the way an Erlang process keeps its state across a code load.
 *
 * The key names the package, the file and the value (`'@notrecode/runs/runs-plugin#driverLocks'`). A change to the
 * value's shape takes a new key, so the reloaded code starts from a fresh value instead of reading one it cannot.
 */
export const processState = <A>(options: { readonly key: string; readonly make: () => A }): A => {
  const values = registry()
  if (values.has(options.key))
    // SAFETY: a key is written only below, by `make` of the same key, and a key names one shape (a new shape, a new key).
    return values.get(options.key) as A
  const made = options.make()
  values.set(options.key, made)
  return made
}
