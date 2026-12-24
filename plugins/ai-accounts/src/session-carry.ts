import { Effect, type FileSystem, Option, type Path } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

interface CarryResult {
  readonly carried: boolean
  readonly detail: string
}

const newline = 0x0a
const pieceBytes = 1 << 20

/** A piece of a file; empty past its end. */
const pieceOf = Effect.fnUntraced(function* (file: FileSystem.File, offset: number, bytes: number) {
  yield* file.seek(BigInt(offset), 'start')

  return Option.getOrElse(yield* file.readAlloc(bytes), () => new Uint8Array())
})

/** How many bytes of a file its complete lines take, read from the end so that a long session is not read whole. */
const completeBytes = Effect.fnUntraced(function* (fs: FileSystem.FileSystem, name: string) {
  const file = yield* fs.open(name)
  let end = Number((yield* file.stat).size)
  while (end > 0) {
    const start = Math.max(0, end - pieceBytes)
    const at = (yield* pieceOf(file, start, end - start)).lastIndexOf(newline)
    if (at >= 0) return start + at + 1
    end = start
  }

  return 0
}, Effect.scoped)

/** Whether `name` starts with the first `bytes` bytes of `source`: a shorter file is answered without reading either. */
const startsWith = Effect.fnUntraced(function* (fs: FileSystem.FileSystem, name: string, source: string, bytes: number) {
  if (!(yield* fs.exists(name)) || Number((yield* fs.stat(name)).size) < bytes) return false
  const left = yield* fs.open(source)
  const right = yield* fs.open(name)
  let offset = 0
  while (offset < bytes) {
    const size = Math.min(pieceBytes, bytes - offset)
    const [one, two] = [yield* pieceOf(left, offset, size), yield* pieceOf(right, offset, size)]
    // A read may answer less than asked for: compare what both hold, and go on from there.
    const both = Math.min(one.length, two.length)
    if (both === 0) return false
    for (let index = 0; index < both; index++) if (one[index] !== two[index]) return false
    offset += both
  }

  return true
}, Effect.scoped)

interface CloneInput {
  readonly fs: FileSystem.FileSystem
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly platform: string
}

/**
 * A copy that shares the source's blocks where the file system can: a long session is over 200 MB, and every change of
 * account wrote it again whole. macOS clones only when asked (`cp -c`, a full copy where the volume cannot);
 * elsewhere the file system's own copy may share them.
 */
const cloneOr = <E>(input: CloneInput, args: ReadonlyArray<string>, plain: Effect.Effect<void, E>) => {
  if (input.platform !== 'darwin') return plain

  return input.spawner.exitCode(ChildProcess.make('/bin/cp', [...args])).pipe(
    Effect.catch(() => Effect.succeed(1)),
    Effect.flatMap(code => (code === 0 ? Effect.void : plain)),
  )
}

const cloneFile = (input: CloneInput, from: string, to: string) => cloneOr(input, ['-c', from, to], input.fs.copyFile(from, to))

/** Merges a folder into `to`: `<from>/.` names what it holds, where the bare name would nest inside a folder already there. */
const cloneFolder = (input: CloneInput, from: string, to: string) =>
  Effect.andThen(input.fs.makeDirectory(to, { recursive: true }), cloneOr(input, ['-cR', `${from}/.`, to], input.fs.copy(from, to, { overwrite: true })))

/**
 * Claude Code keeps a session as `<profile>/projects/<project>/<session>.jsonl`, beside a `<session>/` folder of subagent
 * transcripts and spilled tool results. The project folder is found by the session file rather than derived from the
 * workspace path, so a path Claude Code names its own way (`/tmp` read as `/private/tmp`) still matches.
 *
 * The copy keeps complete lines only (a CLI killed mid-write leaves half a record), lands through a rename with the
 * source's mode, and never touches the source: the original profile stays the rollback. A copy that already extends the
 * source (the session ran on in that profile) is kept, so carrying back never resumes a stale copy over the newer one.
 * The session's `todos/<session>-*.json` follow, so a resumed session keeps its plan. The id names files, so one that is
 * not a plain name is refused rather than read as a path.
 */
const carryClaude = Effect.fn('claude session carry')(function* (input: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly platform: string
  readonly from: string
  readonly to: string
  readonly sessionId: string
}) {
  const fs = input.fs
  const path = input.path
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(input.sessionId) || input.sessionId.includes('..'))
    return { carried: false, detail: `the session id ${JSON.stringify(input.sessionId)} is not a plain file name` } satisfies CarryResult
  const fileName = `${input.sessionId}.jsonl`
  const projectsOf = (profile: string) => path.join(profile, 'projects')
  const projects = yield* fs.readDirectory(projectsOf(input.from)).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const found = yield* Effect.findFirst(projects, project =>
    fs.exists(path.join(projectsOf(input.from), project, fileName)).pipe(Effect.orElseSucceed(() => false)),
  )
  if (found._tag === 'None') return { carried: false, detail: `no session ${input.sessionId} in ${projectsOf(input.from)}` } satisfies CarryResult
  const project = found.value
  const source = path.join(projectsOf(input.from), project, fileName)
  const targetDirectory = path.join(projectsOf(input.to), project)
  const target = path.join(targetDirectory, fileName)
  const complete = yield* completeBytes(fs, source)
  if (complete === 0) return { carried: false, detail: `${source} holds no complete record` } satisfies CarryResult
  // An unreadable copy is replaced like a missing one.
  if (yield* startsWith(fs, target, source, complete).pipe(Effect.orElseSucceed(() => false)))
    return { carried: true, detail: `${target} already holds the session and what followed it` } satisfies CarryResult
  yield* fs.makeDirectory(targetDirectory, { recursive: true })
  const staging = `${target}.carry-${globalThis.crypto.randomUUID()}`
  yield* Effect.gen(function* () {
    yield* cloneFile(input, source, staging)
    yield* fs.truncate(staging, complete)
    yield* fs.chmod(staging, (yield* fs.stat(source)).mode & 0o777)
    yield* fs.rename(staging, target)
  }).pipe(Effect.onError(() => Effect.ignore(fs.remove(staging, { force: true }))))
  // The session file alone resumes the session: its side folder and plan files are extras whose failure is reported, not
  // a reason to start blank.
  const extras = Effect.gen(function* () {
    const sideFolder = path.join(projectsOf(input.from), project, input.sessionId)
    if (yield* fs.exists(sideFolder)) yield* cloneFolder(input, sideFolder, path.join(targetDirectory, input.sessionId))
    const todos = path.join(input.from, 'todos')
    const plans = (yield* fs.readDirectory(todos).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).filter(name =>
      name.startsWith(`${input.sessionId}-`),
    )
    if (plans.length > 0) yield* fs.makeDirectory(path.join(input.to, 'todos'), { recursive: true })
    yield* Effect.forEach(plans, name => cloneFile(input, path.join(todos, name), path.join(input.to, 'todos', name)), { discard: true })
  })
  const extrasFailed = yield* extras.pipe(
    Effect.as(null),
    Effect.catch(error => Effect.succeed(error.message)),
  )

  return {
    carried: true,
    detail: extrasFailed === null ? `copied ${source} to ${target}` : `copied ${source} to ${target}; its side files were not: ${extrasFailed}`,
  } satisfies CarryResult
})

export class SessionCarry {
  static readonly claude = carryClaude
}
