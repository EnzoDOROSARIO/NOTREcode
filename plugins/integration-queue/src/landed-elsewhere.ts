import { Context, Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { gitDirOf, run } from './mergeability.ts'

/**
 * The lander re-creates a batch's commits on main instead of moving them, so a line refused once and landed later
 * under new hashes (or by another line) still reads as refused in the ledger. A line is on main when its merge leaves
 * main's tree unchanged, or when every commit `git cherry` cannot match by patch-id has its title on main. A bookmark
 * origin does not have is unknown and never answered.
 */
const script = `export GIT_DIR="$1"; shift
main=refs/remotes/origin/main
tree=$(git rev-parse -q --verify "$main^{tree}") || exit 0
titles=$(git log --format=%s -n 5000 "$main") || exit 0
for l in "$@"; do
  ref="refs/remotes/origin/$l"
  git rev-parse -q --verify "$ref" >/dev/null || continue
  if [ "$(git merge-tree --write-tree "$main" "$ref" 2>/dev/null)" = "$tree" ]; then echo "$l"; continue; fi
  plus=$(git cherry "$main" "$ref" 2>/dev/null) || continue
  left=$(printf '%s\\n' "$plus" | sed -n 's/^+ //p' | while read -r c; do git log -1 --format=%s "$c"; done | grep -cvxF -- "$titles")
  [ "$left" = 0 ] && echo "$l"
done
exit 0`

/** The rule over a git store the caller already knows: the queue host's clone has no jj to ask for it. */
export const landedAmong = Effect.fn('fleet landed among')(function* (input: {
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
  readonly gitDir: string
  readonly bookmarks: ReadonlyArray<string>
}) {
  const ran = yield* run({ spawner: input.spawner, command: 'bash', args: ['-c', script, 'bash', input.gitDir, ...input.bookmarks] })

  return new Set(ran.stdout.split('\n').filter(line => input.bookmarks.includes(line)))
})

/**
 * Which of `bookmarks` main@origin already holds, in one run over all of them: the refused lines a landing elsewhere
 * moved. Empty when the repo or git cannot answer. The caller names the lines (`refusalBookmarks`), one answer per
 * ledger version, so a redraw never runs git again.
 */
export const landedElsewhere = Effect.fn('fleet landed elsewhere')(
  function* (input: {
    readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
    readonly repo: string
    readonly bookmarks: ReadonlyArray<string>
  }) {
    if (input.bookmarks.length === 0) return new Set<string>()
    const gitDir = yield* gitDirOf({ spawner: input.spawner, repo: input.repo })

    return yield* landedAmong({ spawner: input.spawner, gitDir, bookmarks: input.bookmarks })
  },
  Effect.orElseSucceed((): ReadonlySet<string> => new Set<string>()),
)
