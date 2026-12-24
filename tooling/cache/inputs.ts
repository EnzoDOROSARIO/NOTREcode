import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { Digest } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The working tree as content ids, read from git once per run: `git ls-files -s` gives the mode and the blob id of every
 * tracked file at the index, `git status` names the ones whose working copy differs from the index, and only those are added to a
 * scratch index outside the repository (`git add`), so git records what it would store for them. A key built from these
 * ids is indifferent to mtimes, checkouts and machines: the same bytes and the same mode give the same key on CI, a laptop
 * or a worker. The mode is in the id because a gate executes tracked scripts: a chmod-only change leaves every byte
 * identical while it decides whether the gate can run. Ignored files never count; a deleted file is absent.
 */

class InputsFailed extends Schema.TaggedError<InputsFailed>()('InputsFailed', { message: Schema.String, hint: Schema.String }) {}

/** Repository-relative path to its content id: `<mode> <blob>` for every file the tree holds now. */
export type Tree = ReadonlyMap<string, string>

export const git = (input: { readonly cwd: string; readonly args: ReadonlyArray<string>; readonly env?: Readonly<Record<string, string>> | undefined }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('git', [...input.args], {
          cwd: input.cwd,
          stdin: 'ignore',
          ...(input.env === undefined ? {} : { env: input.env, extendEnv: true }),
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      const code = Number(yield* handle.exitCode)
      if (code !== 0) {
        return yield* new InputsFailed({
          message: `git ${input.args.slice(0, 2).join(' ')} exited ${code}: ${stderr.trim()}`,
          hint: 'Run it in a git checkout.',
        })
      }

      return stdout
    }),
  ).pipe(
    Effect.catchTag('PlatformError', error =>
      Effect.fail(new InputsFailed({ message: `Could not start git: ${error.message}`, hint: 'Install git and put it on PATH.' })),
    ),
  )

const fields = (text: string) => text.split('\0').filter(entry => entry.length > 0)

/** The content id of one file: git's own mode (`100644`, `100755`, …) and the blob it would store. */
const contentId = (mode: string, blob: string) => `${mode} ${blob}`

/** `git ls-files -s -z` entries as content ids: `<mode> <blob> <stage>\t<path>` for every file the index holds. */
const staged = (text: string) => {
  const ids = new Map<string, string>()
  for (const entry of fields(text)) {
    const tab = entry.indexOf('\t')
    const [mode, blob] = entry.slice(0, tab).split(' ')
    if (tab > 0 && mode !== undefined && blob !== undefined) ids.set(entry.slice(tab + 1), contentId(mode, blob))
  }
  return ids
}

/**
 * Content ids for paths the working tree changed or added, in batches so the argv stays bounded: `git add` into a scratch
 * index outside the repository records the mode and the bytes git would store, so the mode is git's portable one and never
 * the platform's raw permission bits. `-f` because a tracked file can still match `.gitignore`; `git status` never lists an
 * untracked ignored file, so forcing adds nothing that was not already a tracked change or an unignored new file.
 */
const worktreeIds = Effect.fn('worktree ids')(function* (input: { readonly cwd: string; readonly paths: ReadonlyArray<string>; readonly index: string }) {
  for (let start = 0; start < input.paths.length; start += 200) {
    const batch = input.paths.slice(start, start + 200)
    yield* git({ cwd: input.cwd, args: ['add', '-f', '--', ...batch], env: { GIT_INDEX_FILE: input.index, GIT_LITERAL_PATHSPECS: '1' } })
  }

  return staged(yield* git({ cwd: input.cwd, args: ['ls-files', '-s', '-z'], env: { GIT_INDEX_FILE: input.index } }))
})

/**
 * The whole working tree as content ids: what every task key is computed from. The scratch index is a temporary directory
 * the run owns, so a reader never writes the repository it reads.
 */
export const readTree = Effect.fn('cache inputs read')((cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      // The status first: a file staged between the two commands then has the id it was staged with, never an older one.
      const status = yield* git({ cwd, args: ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'] })
      const tree = staged(yield* git({ cwd, args: ['ls-files', '-s', '-z'] }))
      const changed: Array<string> = []
      for (const entry of fields(status)) {
        const state = entry.slice(0, 2)
        const file = entry.slice(3)
        if (state.includes('D')) tree.delete(file)
        // A blank second column: the working copy is what the index holds, so its id is read already. A gate's helper has no
        // commit, and there every file of the repository is such an entry. A path the index gave no id is added, never left
        // out. Git reports no edit to a file marked `assume-unchanged` or `skip-worktree`, so neither does this reader.
        else if (!state.endsWith(' ') || !tree.has(file)) changed.push(file)
      }
      if (changed.length > 0) {
        const scratch = yield* fs.makeTempDirectoryScoped()
        for (const [file, id] of yield* worktreeIds({ cwd, paths: changed, index: path.join(scratch, 'index') })) tree.set(file, id)
      }

      return tree satisfies Tree
    }),
  ),
)

/** Whether `file` is `root` or lies under it, on whole segments (`packages` never covers `packages-other`). */
const under = (file: string, root: string) => file === root || file.startsWith(`${root}/`)

/** The files a task reads: every file under one of its roots, plus every file at the top of the repository. */
export const selectInputs = (input: { readonly tree: Tree; readonly roots: ReadonlyArray<string> }): ReadonlyArray<readonly [string, string]> =>
  [...input.tree].filter(([file]) => !file.includes('/') || input.roots.some(root => under(file, root))).sort(([left], [right]) => (left < right ? -1 : 1))

const encoder = new TextEncoder()

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/** sha256 of the parts, each length-prefixed so two different part lists never hash the same. */
export const digest = Effect.fn('cache inputs digest')(function* (parts: ReadonlyArray<string>) {
  const service = yield* Digest.Digest

  const text = parts.map(part => `${part.length}:${part}`).join('\n')
  return hex(yield* service.digest(Digest.sha256, encoder.encode(text)))
})
