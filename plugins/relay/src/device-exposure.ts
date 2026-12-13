/**
 * What one paired device may call. Its pairing lists exposure entries, expanded with the runtime's `exposureOf`
 * (`@default`, `@admin`, `@ui`, operation ids).
 *
 * `@tools` is the one group that cannot be expanded statically: what it stands for is whatever `tools.ids` offers in
 * the current kernel generation, and it changes on every plugin reload. A device that explicitly asks for `@tools`
 * therefore gets the tools the host resolved for this generation, like `server.expose: [\"@tools\"]` does on the
 * transport; without it, a phone would be refused every palette action with no way to list what it may call.
 *
 * `@tools` stops at the tools a full client may run: the ids `@admin` expands to are never added by it, the same rule
 * the transport's `grantOf` applies, so a phone paired `--expose @tools` cannot write secrets, mint a browser login,
 * install an MCP server or pair another device. Those stay what they are for every other caller: a grant the owner
 * names by listing `@admin` itself.
 */
export const deviceExposure = (options: {
  /** The pairing's entries, in the order the owner granted them. */
  readonly entries: ReadonlyArray<string>
  /** The runtime's expansion of one entry (`@default` and friends); a device entry the runtime does not know stays as is. */
  readonly expand: (entries: ReadonlyArray<string>) => ReadonlyArray<string>
  /** The operation ids `tools.list` offered in the current generation. */
  readonly tools: ReadonlySet<string>
  /** The ids the runtime expands `@admin` to (the `admin` audience): what `@tools` may not add to a pairing that named no group. */
  readonly admin: ReadonlySet<string>
}): ReadonlySet<string> => {
  // A pairing that lists `@admin` already holds those ids through the runtime's own expansion: `@tools` adds nothing.
  const grantedAdmin = options.entries.some(entry => entry === '@admin')
  const expanded: Array<string> = []
  for (const entry of options.entries) {
    if (entry === '@tools') expanded.push(...[...options.tools].filter(id => grantedAdmin || !options.admin.has(id)))
    else expanded.push(...options.expand([entry]))
  }
  return new Set(expanded)
}
