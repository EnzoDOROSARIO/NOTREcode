/**
 * The paths a generator owns. `land` restores every one of them from `main@origin` in every commit of the stack and then
 * regenerates once at the tip, so a stack never carries a hand-edited generated file and never conflicts on one.
 *
 * TODO(land): import `generated` from `../regen/generated.ts` once `node --run regen` lands (chunk A of
 * `.tmp/plans/deterministic.md`); this list holds the same paths, without the commands that write them.
 */

/** Generated files, and the generated directories whose whole subtree is generated. */
const generatedPaths: ReadonlyArray<string> = [
  'docs/reference/commands.md',
  'docs/reference/operations.md',
  'docs/reference/config.md',
  'packages/sdk/src/generated/operations.ts',
  'docs/start/quick-start.transcript.txt',
  'pnpm-lock.yaml',
  'apps/cli/artifacts/render-parity',
  'apps/tui/test/__screens__',
]

const isUnder = (file: string, root: string) => file === root || file.startsWith(`${root}/`)

/** True when a generator owns the file, so its content comes from the generator and never from a merge. */
export const isGeneratedPath = (file: string): boolean => generatedPaths.some(root => isUnder(file, root))
