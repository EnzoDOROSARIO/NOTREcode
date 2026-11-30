/**
 * What one paired device may call. Its pairing lists exposure entries, expanded with the runtime's `exposureOf`
 * (`@default`, `@admin`, `@ui`, operation ids).
 *
 * `@tools` is the one group that cannot be expanded statically: what it stands for is whatever `tools.list` offers in
 * the current kernel generation, and it changes on every plugin reload. A device that explicitly asks for `@tools`
 * therefore gets the tools the host resolved for this generation, like `server.expose: ["@tools"]` does on the
 * transport; without it, a phone would be refused every palette action with no way to list what it may call.
 */
export const deviceExposure = (options: {
  /** The pairing's entries, in the order the owner granted them. */
  readonly entries: ReadonlyArray<string>
  /** The runtime's expansion of one entry (`@default` and friends); a device entry the runtime does not know stays as is. */
  readonly expand: (entries: ReadonlyArray<string>) => ReadonlyArray<string>
  /** The operation ids `tools.list` offered in the current generation. */
  readonly tools: ReadonlySet<string>
  /** The ids the runtime treats as `@admin` (`adminOperations`). */
  readonly admin: ReadonlySet<string>
}): ReadonlySet<string> => {
  const expanded: Array<string> = []
  for (const entry of options.entries) {
    if (entry === '@tools') expanded.push(...options.tools)
    else expanded.push(...options.expand([entry]))
  }
  return new Set(expanded)
}
