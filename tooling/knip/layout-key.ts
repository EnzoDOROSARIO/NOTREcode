/**
 * What a knip cache belongs to: the workspace layout. knip stores each file's resolved imports by absolute path
 * (`imports.internal` in its file nodes), so an importer cached before a package moved keeps pointing at the old
 * directory, and the moved package's exports read as unused. Moving packages/docklayout to plugins/docklayout (c4ccb0c)
 * turned `plugins/docklayout types 5` into a phantom 9 that way. Keying the cache directory by the layout makes a move
 * start cold instead of reporting a red nobody can reproduce; a layout that did not change keeps its warm cache.
 */

/** A workspace package as the key reads it: where it lives, repository-relative, and the name it answers to. */
export interface WorkspaceLayoutEntry {
  readonly directory: string
  readonly name: string | undefined
}

/** FNV-1a, 64-bit, as hex. Stable across checkouts, different whenever a directory or a name changes. */
const hash = (input: string): string => {
  let value = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(input)) {
    value ^= BigInt(byte)
    value = (value * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return value.toString(16).padStart(16, '0')
}

/** The layout key: order-insensitive, so the same packages keep the same cache however knip or pnpm lists them. */
export const cacheKeyOf = (workspaces: ReadonlyArray<WorkspaceLayoutEntry>): string =>
  hash(
    [...workspaces]
      .map(workspace => `${workspace.directory}\t${workspace.name ?? ''}`)
      .toSorted()
      .join('\n'),
  )
