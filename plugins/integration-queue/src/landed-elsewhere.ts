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
main="refs/remotes/origin/$1"; shift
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
  /** The branch of origin the queue lands on. */
  readonly base: string
  readonly bookmarks: ReadonlyArray<string>
}) {
  const ran = yield* run({ spawner: input.spawner, command: 'bash', args: ['-c', script, 'bash', input.gitDir, input.base, ...input.bookmarks] })

  return new Set(ran.stdout.split('\n').filter(line => input.bookmarks.includes(line)))
})

/** The two facts about refused lines only git can give. */
export interface RefusalFacts {
  /** The lines the queue's base branch on origin already holds under other commits. */
  readonly landed: ReadonlySet<string>
  /** The lines whose branch origin no longer has. */
  readonly gone: ReadonlySet<string>
}

const unknownFacts: RefusalFacts = { landed: new Set(), gone: new Set() }

/**
 * Both facts for every refused line, for one reader that keeps its last answer. One `git for-each-ref` names the
 * branches this checkout still has, never the network, so a line whose branch is gone costs no process of its own:
 * hundreds of refusals stay in the ledger and nearly all of them lost their branch (2026-12-24: 279 of 281, and one
 * `git rev-parse` each, twice, at every ledger line was 40 % of the process starts on that Mac). The costlier question,
 * whether the base holds a line, is asked again only once the base or one of those branches moved. A repo git cannot answer for,
 * and a ref no fetch ever pruned, answer nothing: unknown is not gone.
 */
export const makeRefusalFacts = (spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>) => {
  let store: { readonly repo: string; readonly gitDir: string } | undefined
  let known: { readonly refs: string; readonly landed: ReadonlySet<string> } | undefined

  return Effect.fn('fleet refusal git facts')(
    function* (input: { readonly repo: string; readonly bookmarks: ReadonlyArray<string>; readonly base?: string }) {
      const base = input.base ?? 'main'
      if (input.bookmarks.length === 0) return unknownFacts
      const gitDir = store?.repo === input.repo ? store.gitDir : yield* gitDirOf({ spawner, repo: input.repo })
      const listed = yield* run({
        spawner,
        command: 'git',
        args: [
          '--git-dir',
          gitDir,
          'for-each-ref',
          '--format=%(objectname) %(refname:strip=3)',
          ...[base, ...input.bookmarks].map(name => `refs/remotes/origin/${name}`),
        ],
      })
      // A cut or failed listing would call every line it lacks gone.
      if (listed.exitCode !== 0 || listed.truncated) return unknownFacts
      store = { repo: input.repo, gitDir }
      const refs = `${gitDir}\n${listed.stdout}`
      const branches = new Set(listed.stdout.split('\n').map(line => line.slice(line.indexOf(' ') + 1)))
      const here = input.bookmarks.filter(name => branches.has(name))
      const gone = new Set(input.bookmarks.filter(name => !branches.has(name)))
      if (known?.refs === refs) return { landed: known.landed, gone }
      const landed = here.length === 0 ? new Set<string>() : yield* landedAmong({ spawner, gitDir, base, bookmarks: here })
      known = { refs, landed }

      return { landed, gone }
    },
    Effect.orElseSucceed(() => unknownFacts),
  )
}
