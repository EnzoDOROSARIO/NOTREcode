import { Effect, Option, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The workspace's file list, the only thing a run sends as its inventory: every tracked file plus the untracked files
 * `.gitignore` does not cover, NUL-separated by the tool that knows the workspace.
 *
 * A jj workspace answers `jj file list`; a git checkout — `main-system.sh`'s worktree on the queue host, a CI clone, any
 * plain checkout — has no `.jj` and used to die with `There is no jj repo in "."` before a shard started (2026-12-14:
 * `landq.sh system-run` could never write `main-system/reds.txt`). So git is the fallback, and its listing means the same
 * thing: `--cached` for the index, `--others --exclude-standard` for the files nobody tracks yet.
 */

class InventoryFailure extends Schema.TaggedError<InventoryFailure>()('InventoryFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A listing program's answer, or none when the program is not installed on this machine. */
type Listing = { readonly _tag: 'Listed'; readonly stdout: string; readonly code: number } | { readonly _tag: 'Missing' }

const readListing = Effect.fn('remote tests listing')(function* (binary: string, args: ReadonlyArray<string>, root: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(ChildProcess.make(binary, [...args], { cwd: root, stdin: 'ignore', stderr: 'ignore' })).pipe(Effect.option)
  if (handle._tag === 'None') return { _tag: 'Missing' } satisfies Listing
  const [stdout, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.value.stdout)), handle.value.exitCode], { concurrency: 'unbounded' })

  return { _tag: 'Listed', stdout, code: Number(code) } satisfies Listing
})

/** The listing, or Missing: a program that cannot start, or whose streams fail, is simply not one this machine has. */
const listing = (binary: string, args: ReadonlyArray<string>, root: string) =>
  readListing(binary, args, root).pipe(Effect.orElseSucceed((): Listing => ({ _tag: 'Missing' })))

/** What a usable inventory must name, so an empty or foreign directory is refused instead of sending nothing. */
const marker = (files: ReadonlyArray<string>) => files.includes('pnpm-lock.yaml') && files.includes('tooling/test-remote/worker.sh')

const split = (stdout: string) => stdout.split('\0').filter(Boolean)

/** `jj file list`'s answer (`-T` puts a NUL after each path), when jj knows this workspace. */
const fromJj = (root: string) =>
  listing('jj', ['--no-pager', '--color=never', 'file', 'list', '-T', 'if(file_type == "file", path ++ "\\0")'], root).pipe(
    Effect.map(answer => (answer._tag === 'Listed' && answer.code === 0 && marker(split(answer.stdout)) ? Option.some(split(answer.stdout)) : Option.none())),
  )

/** `git ls-files`'s answer: the index, plus the files nobody tracks yet and `.gitignore` does not cover. */
const fromGit = (root: string) =>
  listing('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root).pipe(
    Effect.map(answer => (answer._tag === 'Listed' && answer.code === 0 && marker(split(answer.stdout)) ? Option.some(split(answer.stdout)) : Option.none())),
  )

export const inventory = Effect.fn('remote tests inventory')(function* (root: string) {
  const fromJjWorkspace = yield* fromJj(root)
  if (fromJjWorkspace._tag === 'Some') return fromJjWorkspace.value
  const fromGitCheckout = yield* fromGit(root)
  if (fromGitCheckout._tag === 'Some') return fromGitCheckout.value

  return yield* new InventoryFailure({
    message: 'cannot inventory the NOTREcode workspace',
    hint: 'Run this from the root of a notrecode workspace: a jj workspace (`jj file list`) or a git checkout (`git ls-files`).',
  })
})
