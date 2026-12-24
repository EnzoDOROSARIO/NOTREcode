import { Context, Effect, Schema } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { gitDirOf, run } from './mergeability.ts'

/**
 * The lander re-creates a batch's commits on main instead of moving them, so a line refused once and landed later
 * under new hashes (or by another line) still reads as refused in the ledger. A line is on main when its merge leaves
 * main's tree unchanged, or when every commit `git cherry` cannot match by patch-id has its title on main. A bookmark
 * origin does not have is unknown and never answered.
 */
const held = `export GIT_DIR="$1"; shift
main="refs/remotes/origin/$1"; shift
tree=$(git rev-parse -q --verify "$main^{tree}") || exit 0
titles_of() { git log --format=%s -n 5000 "$1"; }
# The commits of $2 that $1 (whose titles are $3) holds neither by patch-id nor by title.
missing() {
  local plus
  plus=$(git cherry "$1" "$2" 2>/dev/null) || return 1
  printf '%s\\n' "$plus" | sed -n 's/^+ //p' | while read -r c; do
    git log -1 --format=%s "$c" | grep -qxF -- "$3" || echo "$c"
  done
}
merged() { [ "$(git merge-tree --write-tree "$main" "$1" 2>/dev/null)" = "$tree" ]; }
titles=$(titles_of "$main") || exit 0
`

const script = `${held}
for l in "$@"; do
  ref="refs/remotes/origin/$l"
  git rev-parse -q --verify "$ref" >/dev/null || continue
  if merged "$ref"; then echo "$l"; continue; fi
  left=$(missing "$main" "$ref" "$titles") || continue
  [ -z "$left" ] && echo "$l"
done
exit 0`

/** Where the change of commit $1 is: `main <commit>`, or `line <name>` for each of the open lines that hold it together. */
const placeScript = `${held}
commit=$1; shift
echo "title $(git log -1 --format=%s "$commit")"
left=$(missing "$main" "$commit" "$titles") || exit 1
if merged "$commit" || [ -z "$left" ]; then
  if git merge-base --is-ancestor "$commit" "$main"; then echo "main $(git rev-parse "$commit")"; exit 0; fi
  title=$(git log -1 --format=%s "$commit")
  found=$(git log -n 5000 --format='%H %s' "$main" | title="$title" awk '!done && substr($0, 42) == ENVIRON["title"] { print $1; done = 1 }')
  echo "main \${found:-$(git rev-parse "$main")}"; exit 0
fi
lines=
for l in "$@"; do
  ref="refs/remotes/origin/$l"
  git rev-parse -q --verify "$ref" >/dev/null || continue
  there=$(missing "$ref" "$commit" "$(titles_of "$ref")") || continue
  next=$(printf '%s\\n' "$left" | while read -r c; do printf '%s\\n' "$there" | grep -qx "$c" && echo "$c"; done)
  [ "$next" = "$left" ] && continue
  lines="$lines $l"; left=$next
  [ -z "$left" ] && break
done
[ -z "$left" ] && for l in $lines; do echo "line $l"; done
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

/** git or jj answered no in the queue's checkout, so where a change stands is unknown. */
class CheckoutUnread extends Schema.TaggedError<CheckoutUnread>()('CheckoutUnread', { message: Schema.String, hint: Schema.String }) {
  static readonly of = (input: { readonly stderr: string; readonly repo: string }) =>
    new CheckoutUnread({ message: input.stderr.trim(), hint: `Check that \`git\` and \`jj\` answer in ${input.repo}, then retry.` })
}

/** Where one change stands: on main, in the open lines that hold it together, or in neither. */
interface ChangePlace {
  readonly commit: string
  readonly title: string
  /** The commit of main that holds it (main's tip when only its content matches). */
  readonly main: string | null
  readonly lines: ReadonlyArray<string>
}

/** `ref` as the queue's checkout names it: a branch of origin or of this checkout, a commit, or a change id. */
const commitOf = Effect.fn('fleet change commit')(function* (input: {
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
  readonly repo: string
  readonly gitDir: string
  readonly name: string
}) {
  for (const ref of [`refs/remotes/origin/${input.name}`, `refs/heads/${input.name}`, ...(/^[0-9a-f]{7,40}$/u.test(input.name) ? [input.name] : [])]) {
    const ran = yield* run({ spawner: input.spawner, command: 'git', args: ['--git-dir', input.gitDir, 'rev-parse', '-q', '--verify', `${ref}^{commit}`] })
    if (ran.exitCode === 0) return ran.stdout.trim()
  }
  const revision = `present(${JSON.stringify(input.name)})`
  const ran = yield* run({
    spawner: input.spawner,
    command: 'jj',
    args: ['--no-pager', '--color=never', 'log', '--ignore-working-copy', '--no-graph', '-n', '1', '-r', revision, '-T', 'commit_id'],
    cwd: input.repo,
  })
  if (ran.exitCode !== 0) return yield* CheckoutUnread.of({ stderr: ran.stderr, repo: input.repo })

  return ran.stdout.trim() === '' ? null : ran.stdout.trim()
})

/**
 * Follows a change past the name it was announced under: the lead lands it in a regrouped or renamed line, and its
 * author still waits for the old name. The first of `names` the checkout knows is the change; null when it knows none.
 */
export const placeOfChange = Effect.fn('fleet change place')(function* (input: {
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
  readonly repo: string
  /** The branch of origin the queue lands on. */
  readonly base: string
  readonly names: ReadonlyArray<string>
  readonly open: ReadonlyArray<string>
}) {
  const gitDir = yield* gitDirOf(input)
  let commit: string | null = null
  for (const name of input.names) commit ??= yield* commitOf({ ...input, gitDir, name })
  if (commit === null) return null
  const ran = yield* run({ spawner: input.spawner, command: 'bash', args: ['-c', placeScript, 'bash', gitDir, input.base, commit, ...input.open] })
  if (ran.exitCode !== 0) return yield* CheckoutUnread.of({ stderr: ran.stderr, repo: input.repo })
  const answers = (word: string) => ran.stdout.split('\n').flatMap(line => (line.startsWith(`${word} `) ? [line.slice(word.length + 1)] : []))

  return { commit, title: answers('title')[0] ?? '', main: answers('main')[0] ?? null, lines: answers('line') } satisfies ChangePlace
})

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
