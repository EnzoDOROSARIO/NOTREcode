import { Effect, Schema, Stream } from 'effect'
import { Digest } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The working tree as content ids, read from git once per run: `git ls-files -s` gives the blob id of every tracked
 * file at the index, `git status` names the ones the working tree changed or added, and only those are hashed again
 * (`git hash-object`). A key built from these ids is indifferent to mtimes, checkouts and machines: the same bytes give
 * the same key on CI, a laptop or a worker. Ignored files never count; a deleted file is absent.
 */

class InputsFailed extends Schema.TaggedError<InputsFailed>()('InputsFailed', { message: Schema.String, hint: Schema.String }) {}

/** Repository-relative path to its content id: git's blob sha for every file the tree holds now. */
export type Tree = ReadonlyMap<string, string>

const git = (input: { readonly cwd: string; readonly args: ReadonlyArray<string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...input.args], { cwd: input.cwd, stdin: 'ignore' }))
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

/** Content ids for paths the working tree changed or added, in batches so the argv stays bounded. */
const hashWorkingFiles = (input: { readonly cwd: string; readonly paths: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const ids = new Map<string, string>()
    for (let start = 0; start < input.paths.length; start += 200) {
      const batch = input.paths.slice(start, start + 200)
      const output = yield* git({ cwd: input.cwd, args: ['hash-object', '--', ...batch] })
      const lines = output.split('\n').filter(line => line.length > 0)
      batch.forEach((file, index) => {
        const id = lines[index]
        if (id !== undefined) ids.set(file, id)
      })
    }
    return ids
  })

/** The whole working tree as content ids: what every task key is computed from. */
export const readTree = Effect.fn('cache inputs read')(function* (cwd: string) {
  const tree = new Map<string, string>()
  for (const entry of fields(yield* git({ cwd, args: ['ls-files', '-s', '-z'] }))) {
    const tab = entry.indexOf('\t')
    const id = entry.slice(0, tab).split(' ')[1]
    if (tab > 0 && id !== undefined) tree.set(entry.slice(tab + 1), id)
  }
  const changed: Array<string> = []
  for (const entry of fields(yield* git({ cwd, args: ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'] }))) {
    const status = entry.slice(0, 2)
    const file = entry.slice(3)
    if (status.includes('D')) tree.delete(file)
    else changed.push(file)
  }
  for (const [file, id] of yield* hashWorkingFiles({ cwd, paths: changed })) tree.set(file, id)
  return tree satisfies Tree
})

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
