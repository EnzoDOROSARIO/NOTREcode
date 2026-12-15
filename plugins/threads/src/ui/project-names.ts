/**
 * How a project is named when several folders share one: many rows read just `project`, so a namesake grows the fewest
 * parent folders that tell it apart, drawn muted after the name the way VS Code shows `index.ts · src/a` (VISION
 * §10.17). One pure function, so the thread list's project filter, the folder picker and its chips never name the same two
 * folders differently. A folder whose name nobody shares stays bare.
 */

/** One folder's name and the parents that tell it from a namesake. */
export interface ProjectName {
  /** The path's last folder, what a row shows first. */
  readonly name: string
  /** The shortest run of parent folders no namesake shares (`a`, `a/x`); `''` when the name is enough. */
  readonly suffix: string
}

/** A path's folders, shortest last (`~/a/project` → `['~', 'a', 'project']`), whichever separator its platform wrote. */
const segmentsOf = (path: string): ReadonlyArray<string> => path.split(/[\\/]/u).filter(segment => segment !== '')

/** The last `depth` folders, joined: the shortest form that can name one folder among several. */
const suffixOf = (segments: ReadonlyArray<string>, depth: number): string =>
  (depth >= segments.length ? segments : segments.slice(segments.length - depth)).join('/')

/**
 * What every path is called among the others: the name, and for the namesakes only the shortest parent suffix that no
 * other folder of the same name shares. A suffix is compared with its whole string, so `a/x` and `b/x` tell apart two
 * folders whose own parent is `x` as well.
 */
export const projectNames = (paths: ReadonlyArray<string>): ReadonlyMap<string, ProjectName> => {
  const segments = new Map(paths.map(path => [path, segmentsOf(path)]))
  // A suffix is drawn from the parents alone: the name leads the row, so it never has to be repeated in it.
  const parents = new Map(paths.map(path => [path, (segments.get(path) ?? []).slice(0, -1)]))
  const names = new Map(paths.map(path => [path, (segments.get(path) ?? []).at(-1) ?? path]))
  const namesakes = new Set(paths.filter(path => paths.some(other => other !== path && names.get(other) === names.get(path))))
  const depths = new Map(paths.map(path => [path, 1]))
  const suffixFor = (path: string) => suffixOf(parents.get(path) ?? [], depths.get(path) ?? 1)
  for (let round = 0; round <= paths.length; round += 1) {
    const colliding = paths.filter(path => namesakes.has(path) && paths.some(other => other !== path && suffixFor(other) === suffixFor(path)))
    if (colliding.length === 0) break
    // One parent further for every namesake still sharing a suffix; a path with nothing left to show gives what it has.
    for (const path of colliding) depths.set(path, Math.min((depths.get(path) ?? 1) + 1, (parents.get(path) ?? []).length))
  }
  return new Map(
    paths.map(path => {
      const name = names.get(path) ?? path
      if (!namesakes.has(path)) return [path, { name, suffix: '' }]
      const suffix = suffixFor(path)
      // Two folders alike down to the root (a relative path, a repeated one) still need telling apart: the path does it.
      const colliding = paths.some(other => other !== path && names.get(other) === name && suffixFor(other) === suffix)
      return [path, { name, suffix: colliding && suffix === '' ? path : suffix }]
    }),
  )
}

/** One path on its own: its folder name, with no namesake to be told apart from. */
export const projectName = (path: string): ProjectName => ({ name: segmentsOf(path).at(-1) ?? path, suffix: '' })
