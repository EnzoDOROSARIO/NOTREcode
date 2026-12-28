import { type Context, Deferred, Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { run } from './checkout-git.ts'
import { gitDirOf } from './mergeability.ts'

/**
 * The lander re-creates a batch's commits on main instead of moving them, so a line refused once and landed later
 * under new hashes (or by another line) still reads as refused in the ledger. A line is on main when its merge leaves
 * main's tree unchanged, or when every commit `git cherry` cannot match by patch-id has its title on main. A bookmark
 * origin does not have is unknown and never answered.
 */
export const heldByMain = `export GIT_DIR="$1"; shift
main="refs/remotes/origin/$1"; shift
tree=$(git rev-parse -q --verify "$main^{tree}") || exit 0
titles_of() { git log --format=%s -n 5000 "$1"; }
# The commits of $2 that $1 (whose titles are $3) holds neither by patch-id nor by title. All titles are looked up in one
# go: a search of main's 5,000 titles per commit took 22 of this check's 25 s (20 lines, 161 commits, 2026-12-24).
missing() {
  local plus titled
  plus=$(git cherry "$1" "$2" 2>/dev/null) || return 1
  plus=$(printf '%s\\n' "$plus" | sed -n 's/^+ //p')
  [ -z "$plus" ] && return 0
  titled=$(printf '%s\\n' "$plus" | git log --no-walk=unsorted --stdin --format='%H %s') || return 1
  printf '%s\\n' "$titled" | awk 'NR == FNR { held[$0]; next } !(substr($0, 42) in held) { print $1 }' <(printf '%s\\n' "$3") -
}
merged() { [ "$(git merge-tree --write-tree "$main" "$1" 2>/dev/null)" = "$tree" ]; }
titles=$(titles_of "$main") || exit 0
`

/** One line per branch judged, `held` or `open` with the commit it was judged at, so a run cut half-way keeps what it found. */
const script = `${heldByMain}
for l in "$@"; do
  commit=$(git rev-parse -q --verify "refs/remotes/origin/$l") || continue
  if merged "$commit"; then echo "held $commit $l"; continue; fi
  left=$(missing "$main" "$commit" "$titles") || continue
  if [ -z "$left" ]; then echo "held $commit $l"; else echo "open $commit $l"; fi
done
exit 0`

interface Judged {
  readonly bookmark: string
  /** The commit origin's branch stood at when git judged it. */
  readonly commit: string
  readonly held: boolean
}

interface JudgeInput {
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
  readonly gitDir: string
  /** The branch of origin the queue lands on. */
  readonly base: string
  readonly bookmarks: ReadonlyArray<string>
}

/** What git said about each branch it got to. One it could not judge, or did not reach in time, is not in the answer. */
const judge = Effect.fn('fleet landed among')(function* (input: JudgeInput) {
  const ran = yield* run({ spawner: input.spawner, command: 'bash', args: ['-c', script, 'bash', input.gitDir, input.base, ...input.bookmarks] })

  return ran.stdout.split('\n').flatMap((line): ReadonlyArray<Judged> => {
    const [verdict = '', commit = '', bookmark = ''] = line.split(' ')

    return (verdict === 'held' || verdict === 'open') && input.bookmarks.includes(bookmark) ? [{ bookmark, commit, held: verdict === 'held' }] : []
  })
})

/** The rule over a git store the caller already knows: the queue host's clone has no jj to ask for it. */
export const landedAmong = (input: JudgeInput) => Effect.map(judge(input), judged => new Set(judged.flatMap(line => (line.held ? [line.bookmark] : []))))

/** The two facts about refused lines only git can give. */
export interface RefusalFacts {
  /** The lines the queue's base branch on origin already holds under other commits. */
  readonly landed: ReadonlySet<string>
  /** The lines whose branch origin no longer has. */
  readonly gone: ReadonlySet<string>
}

const unknownFacts: RefusalFacts = { landed: new Set(), gone: new Set() }

/** How long the reads of a server that just started wait, together and once, for its first answer. */
const firstAnswerWithin = '1 second'

export interface RefusalFactsRequest {
  readonly repo: string
  readonly bookmarks: ReadonlyArray<string>
  readonly base?: string
  /** The ledger these lines come from, as it stands: one version is checked once. Null when unknown: every read asks. */
  readonly version: string | null
}

/**
 * Both facts for every refused line, for one reader. A read gets the last known answer at once and a check goes on
 * behind it; only before the first answer do reads wait, together and for a second at most. One check runs at a time, and what is asked meanwhile is answered by the one after it: on
 * 2026-12-24 the landing waits started 24 of them within 25 s of a restart, and 21 were cut at their 60 s limit.
 *
 * One `git for-each-ref` names the branches this checkout still has, never the network, so a line whose branch is gone
 * costs no process of its own: hundreds of refusals stay in the ledger and nearly all of them lost their branch. A
 * branch found on the base is never judged again at that commit; one that was not is judged again only once the base or
 * the branch moved. What git could not say changes nothing: a repo it cannot answer for, a listing that failed and a
 * branch a cut run did not reach leave the last answer, and the next ledger line asks again.
 */
export const makeRefusalFacts = (spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>) => {
  let store: { readonly repo: string; readonly gitDir: string } | undefined
  let known = unknownFacts
  /** Each branch git judged, by base and commit, with the commit of the base it was held against. */
  let judged: ReadonlyMap<string, { readonly held: boolean; readonly against: string }> = new Map()
  let asked: string | undefined
  let waiting: RefusalFactsRequest | undefined
  /** Done when no check is left to run; undefined while none runs. */
  let running: Deferred.Deferred<void> | undefined
  /** Done once the first check ended or took longer than `firstAnswerWithin`: until then there is no last answer to give. */
  let first: Deferred.Deferred<void> | undefined

  const check = Effect.fn('fleet refusal git facts')(function* (input: RefusalFactsRequest) {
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
    if (listed.exitCode !== 0 || listed.truncated) return known
    store = { repo: input.repo, gitDir }
    const commits = new Map(listed.stdout.split('\n').map(line => [line.slice(line.indexOf(' ') + 1), line.slice(0, line.indexOf(' '))] as const))
    const against = commits.get(base) ?? ''
    const keyOf = (commit: string) => `${gitDir}\t${base}\t${commit}`
    const here = input.bookmarks.flatMap(name => {
      const commit = commits.get(name)

      return commit === undefined ? [] : [{ name, commit }]
    })
    // Until a first check ends nothing is known, and every refusal reads as work left: say which branches are gone now.
    if (known === unknownFacts) known = { landed: unknownFacts.landed, gone: new Set(input.bookmarks.filter(name => !commits.has(name))) }
    const open = here.filter(({ commit }) => {
      const last = judged.get(keyOf(commit))

      return last === undefined || (!last.held && last.against !== against)
    })
    const answers = open.length === 0 ? [] : yield* judge({ spawner, gitDir, base, bookmarks: open.map(({ name }) => name) })
    const all = new Map([...judged, ...answers.map(line => [keyOf(line.commit), { held: line.held, against }] as const)])
    // Only the branches origin still has are remembered, so what is kept does not grow with the ledger.
    judged = new Map(
      here.flatMap(({ commit }) => {
        const verdict = all.get(keyOf(commit))

        return verdict === undefined ? [] : [[keyOf(commit), verdict] as const]
      }),
    )

    return {
      landed: new Set(here.flatMap(({ name, commit }) => (all.get(keyOf(commit))?.held === true ? [name] : []))),
      gone: new Set(input.bookmarks.filter(name => !commits.has(name))),
    }
  })

  const drain = Effect.gen(function* () {
    while (waiting !== undefined) {
      // oxlint-disable-next-line antislop/no-passthrough-variable -- snapshot: a read may ask for more while this check runs
      const next = waiting
      waiting = undefined
      known = yield* check(next).pipe(Effect.orElseSucceed(() => known))
    }
    // In the same step as the last look at `waiting`: a read that comes now starts its own check.
    running = undefined
  })

  /** Waits for the check that runs now and the one asked for meanwhile; at once when none runs. */
  const settled = Effect.suspend(() => (running === undefined ? Effect.void : Deferred.await(running)))

  const start = Effect.fnUntraced(function* () {
    if (running !== undefined) return
    const done = Deferred.makeUnsafe<void>()
    running = done
    // Detached: the check outlives the caller that started it, never its own programs' time limits.
    yield* Effect.forkDetach(
      drain.pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            if (running === done) running = undefined

            return Deferred.succeed(done, undefined)
          }),
        ),
      ),
    )
    if (first !== undefined) return
    const answered = Deferred.makeUnsafe<void>()
    first = answered
    yield* Effect.forkDetach(Deferred.await(done).pipe(Effect.timeoutOption(firstAnswerWithin), Effect.andThen(Deferred.succeed(answered, undefined))))
  })

  return {
    /** The last answer git gave: a new object each time a check ends, so an answer built on an older one is told apart. */
    known: () => known,
    settled,
    /** The last known answer; starts a check behind it when these lines were not asked about yet. */
    read: Effect.fnUntraced(function* (input: RefusalFactsRequest) {
      const key = [input.version, input.repo, input.base, ...input.bookmarks].join('\t')
      if (input.version === null || asked !== key) {
        asked = key
        waiting = input
        yield* start()
      }
      if (first !== undefined) yield* Deferred.await(first)

      return known
    }),
  }
}
