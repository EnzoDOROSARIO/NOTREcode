import { Host, LaunchPriority } from '@notrecode/host'
import { Clock, Config, DateTime, Effect, FileSystem, Option, Path, Ref, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { BuildInputs, inputsFile } from '../../web/src/build-inputs.ts'
import { OldAssets } from '../../web/src/old-assets.ts'
import { withWebBuildLock } from './web-build-lock.ts'
import type { WebBuildNews } from './web-build-news.ts'

/**
 * The web half of `notre serve --pinned` (docs/guide/hot-reload.md): one web build per update that touched the page, instead
 * of `--hot`'s permanent watch child.
 *
 * The page may never be newer than the server that answers it, nor made of two revisions. So a build runs only while this
 * process runs the commit the checkout holds (`HotGate.serves`), into a folder beside the served one, and is copied over
 * only when the checkout still is that commit with no edited file; anything else throws the build away and keeps the page.
 */

/** Why the page was not built or not served, and whether to look again on its own. */
class WebUpdateStopped extends Schema.TaggedError<WebUpdateStopped>()('WebUpdateStopped', {
  message: Schema.String,
  hint: Schema.String,
  again: Schema.Boolean,
  /** What was measured when it stopped: shown with the message, and never a reason to say it again. */
  measured: Schema.optionalKey(Schema.String),
}) {}

const stampFile = '.source-commit'
const pageFiles = ['apps', 'packages', 'plugins', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']

interface WebUpdatesInput {
  /** The checkout, and the directory the server serves its page from. */
  readonly root: string
  readonly outDir: string
  /** Where builds are made before they are served: this server's own, emptied when it starts. */
  readonly stagingRoot: string
  /** `HotGate.serves`: the commit this process runs, null while it is not the checkout's. */
  readonly serves: Stream.Stream<string | null>
  /** Why the machine counts as short of memory, with its numbers; none while it is not. */
  readonly memoryShort: Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner>
  readonly news: WebBuildNews
  readonly retryAfter?: number
}

/**
 * Copies a complete build over the served one. Each file arrives whole (a rename), the hashed ones first and `index.html`
 * after everything it names, then the notes that say what the directory holds: cut anywhere, the page is the old one or
 * the new one, and a cut before the last note is done again.
 */
const publish = Effect.fn('web update publish')(function* (input: { readonly from: string; readonly outDir: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const incoming = path.join(input.outDir, '.incoming')
  const prune = yield* OldAssets.track({ outDir: input.outDir })
  const names = yield* fs.readDirectory(input.from, { recursive: true })
  const files = yield* Effect.filter(names, name => Effect.map(fs.stat(path.join(input.from, name)), info => info.type === 'File'), { concurrency: 16 })
  const place = (name: string) =>
    Effect.gen(function* () {
      const target = path.join(input.outDir, name)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      const arriving = path.join(incoming, name.replaceAll(path.sep, '__'))
      yield* fs.copyFile(path.join(input.from, name), arriving)
      yield* fs.rename(arriving, target)
    })
  const last = ['index.html', inputsFile, stampFile]
  const first = files.filter(name => !last.includes(name))
  yield* fs.remove(incoming, { recursive: true, force: true })
  yield* fs.makeDirectory(incoming, { recursive: true })
  yield* fs.remove(path.join(input.outDir, inputsFile), { force: true })
  yield* Effect.forEach(first, place, { concurrency: 8, discard: true })
  yield* Effect.forEach(
    last.filter(name => files.includes(name)),
    place,
    { discard: true },
  )
  yield* fs.remove(incoming, { recursive: true, force: true })
  yield* prune(files)
})

/** The last lines of a failed build that say something, without the terminal's colours. */
const reasonOf = (output: string) =>
  output
    // oxlint-disable-next-line no-control-regex -- terminal colours start with the escape character
    .replaceAll(/\u001b\[[\d;]*m/gu, '')
    .split('\n')
    .map(line => line.trim())
    .find(line => /error|failed|cannot/iu.test(line))
    ?.slice(0, 400)

export const followWebUpdates = Effect.fn('web updates follow')(function* (input: WebUpdatesInput) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const script = path.join(input.root, 'apps', 'web', 'src', 'build.ts')
  const git = (...args: ReadonlyArray<string>) =>
    spawner.string(ChildProcess.make('git', ['--no-optional-locks', '-C', input.root, ...args])).pipe(Effect.map(text => text.trim()))
  /** Refuses unless the checkout holds exactly `commit`: a build reads the files, not the commit. */
  const holds = Effect.fn('web update checkout')(function* (commit: string) {
    const head = yield* git('rev-parse', 'HEAD')
    if (head !== commit)
      return yield* new WebUpdateStopped({
        message: `the checkout moved to ${head.slice(0, 12)} while this server runs ${commit.slice(0, 12)}`,
        hint: 'Run notre serve --restart: the next server builds the page of the revision it runs.',
        again: true,
      })
    const [edited, ...more] = (yield* git('diff', '--name-only', 'HEAD', '--', ...pageFiles)).split('\n').filter(line => line !== '')
    if (edited === undefined) return
    return yield* new WebUpdateStopped({
      message: `${edited}${more.length === 0 ? ' is' : ` and ${more.length} more are`} edited in the checkout, and only a committed revision is served`,
      hint: 'Commit or undo the edits in the checkout this server runs from: the page is built within a minute.',
      again: true,
    })
  })
  const stamped = fs.readFileString(path.join(input.outDir, stampFile)).pipe(
    Effect.map(text => text.trim()),
    Effect.orElseSucceed(() => ''),
  )
  /** Runs the one-shot build into `outDir`, at the lowest priority; it waits its turn among the machine's heavy runs itself. */
  const build = Effect.fn('web update build')(function* (outDir: string) {
    const child = yield* Effect.flatMap(
      LaunchPriority.launch({
        priority: 19,
        binary: host.execPath,
        args: [script, '--out-dir', outDir],
        options: { cwd: path.join(input.root, 'apps', 'web'), extendEnv: true, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      }),
      command => spawner.spawn(command),
    )
    // Waited for, not only signalled: a build that outlives its server would read a checkout nobody watches.
    yield* Effect.addFinalizer(() =>
      child.kill({ forceKillAfter: '5 seconds' }).pipe(Effect.andThen(child.exitCode), Effect.timeout('10 seconds'), Effect.ignore),
    )
    const [said, code] = yield* Effect.all(
      [
        child.all.pipe(
          Stream.decodeText,
          // Enough for an error and its place; a build that names every file it wrote is not kept.
          Stream.runFold(
            () => '',
            (kept, text) => (kept + text).slice(-20_000),
          ),
        ),
        child.exitCode,
      ],
      { concurrency: 2 },
    )
    if (code === 0) return
    return yield* new WebUpdateStopped({
      message: reasonOf(said) ?? `the web build ended with code ${code}`,
      hint: 'The next update that fixes it is built and served on its own; notre serve --restart tries this one again.',
      again: false,
    })
  }, Effect.scoped)
  /** One look: the served page is `commit`'s when this ends well. */
  const look = Effect.fn('web update')(function* (commit: string) {
    if ((yield* stamped) === commit) return yield* input.news.unchanged
    yield* holds(commit)
    const short = yield* input.memoryShort
    if (Option.isSome(short))
      return yield* new WebUpdateStopped({
        message: 'this machine is short of memory, so the new page waits',
        hint: 'Nothing to do: it is tried again every minute. Closing a large app brings it sooner.',
        again: true,
        measured: short.value,
      })
    yield* withWebBuildLock({
      root: input.root,
      body: Effect.gen(function* () {
        // The command's own build (`apps/cli/build.ts`) writes the same directory: it may have made this page meanwhile.
        if ((yield* stamped) === commit) return yield* input.news.ready({ line: 'the web page of this update is served', millis: '0' })
        if (yield* BuildInputs.current({ root: input.root, outDir: input.outDir })) {
          yield* holds(commit)
          yield* fs.writeFileString(path.join(input.outDir, stampFile), `${commit}\n`)
          return yield* input.news.unchanged
        }
        const started = yield* Clock.currentTimeMillis
        yield* input.news.started
        yield* fs.makeDirectory(input.stagingRoot, { recursive: true })
        const staging = yield* fs.makeTempDirectoryScoped({ directory: input.stagingRoot, prefix: 'build-' })
        yield* build(staging)
        yield* holds(commit)
        const millis = String((yield* Clock.currentTimeMillis) - started)
        yield* publish({ from: staging, outDir: input.outDir }).pipe(
          Effect.andThen(input.news.ready({ line: `the web page of ${commit.slice(0, 12)} was built in ${millis} ms, open pages take it over`, millis })),
          // A page half copied, or copied and not served, would wait for the next update to be put right.
          Effect.uninterruptible,
        )
      }).pipe(Effect.scoped),
    })
  })
  /** When the served page fell behind the server, over every update since; none while it is the right one. */
  const behind = yield* Ref.make(Option.none<string>())
  /** Looks until there is nothing left to do for `commit`; a failure is said once, however often it is met. */
  const settle = Effect.fn('web update settle')(function* (commit: string) {
    let said = ''
    while (true) {
      const stopped = yield* look(commit).pipe(
        Effect.as(undefined),
        Effect.catch(error =>
          Effect.succeed(
            error._tag === 'WebUpdateStopped'
              ? error
              : { message: error.message, hint: 'It is tried again every minute; notre serve --restart tries it now.', again: true },
          ),
        ),
      )
      if (stopped === undefined) return yield* Ref.set(behind, Option.none())
      if (stopped.message !== said) {
        const now = DateTime.formatIso(yield* DateTime.now)
        const since = yield* Ref.modify(behind, known => {
          const from = Option.getOrElse(known, () => `${now.slice(0, 10)} ${now.slice(11, 16)} UTC`)

          return [from, Option.some(from)] as const
        })
        const reason = `${stopped.message}${'measured' in stopped && stopped.measured !== undefined ? ` (${stopped.measured})` : ''}`
        yield* input.news.failed({
          problem: `web build of ${commit.slice(0, 12)}: ${reason}; the open pages keep the build they have, behind since ${since}`,
          shown: `${reason}; this page is behind since ${since}`,
          hint: stopped.hint,
        })
      }
      said = stopped.message
      if (!stopped.again) return
      yield* Effect.sleep(input.retryAfter ?? 60_000)
    }
  })
  // What a server that was killed left there.
  yield* fs.remove(input.stagingRoot, { recursive: true, force: true }).pipe(Effect.ignore)
  // A newer answer ends the build of the one before it.
  yield* input.serves.pipe(
    Stream.switchMap(commit => (commit === null ? Stream.empty : Stream.fromEffectDrain(settle(commit)))),
    Stream.runDrain,
  )
})

/** `followWebUpdates` for the checkout this CLI runs from. */
export const watchWebUpdates = Effect.fn('web updates watch')(function* (
  options: Pick<WebUpdatesInput, 'serves' | 'memoryShort' | 'news'> & {
    readonly home: string
    readonly report: (line: string) => Effect.Effect<void>
    /** Records the web sources this server builds, so an update that changes only them needs no restart. */
    readonly cover: (input: { readonly directories: ReadonlyArray<string>; readonly sourceFiles: boolean }) => Effect.Effect<void>
  },
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
  const webSources = path.join(root, 'apps', 'web', 'src')
  if (!(yield* fs.exists(webSources))) return yield* options.report('hot: this build has no web UI sources; the page stays as it is')
  const override = yield* Config.option(Config.String('NOTRECODE_WEB_DIST'))
  const outDir = Option.getOrElse(override, () => path.join(root, 'apps', 'web', 'dist'))
  yield* options.cover({ directories: [webSources], sourceFiles: false })
  yield* followWebUpdates({ root, outDir, stagingRoot: path.join(options.home, 'cache', 'web-build'), ...options })
})
