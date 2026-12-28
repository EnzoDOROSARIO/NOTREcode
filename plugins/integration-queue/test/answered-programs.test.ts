import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { Cause, Effect, Exit, FileSystem, Path, type Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { type Answering, answeredPrograms, type History, memoryHistory, realHistory } from './answered-programs.ts'

/**
 * The contract of `answered-programs.ts`: every case runs against real git, jj and `sh` and against the answers from
 * memory, with the same assertions, so the two cannot drift apart. A test that needs a command or an outcome no case here
 * has adds the case first.
 */

type Services = ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path | Scope.Scope

interface World {
  readonly history: History
  /** Runs a program of this world and answers its exit code and both outputs. */
  readonly ask: (
    command: string,
    args: ReadonlyArray<string>,
    options?: { readonly cwd?: string; readonly env?: Record<string, string> },
  ) => Effect.Effect<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }>
}

const askWith =
  (spawner: ChildProcessSpawner.ChildProcessSpawner['Service']): World['ask'] =>
  (command, args, options = {}) =>
    captureProcess({ command, args, ...options, timeout: '30 seconds', maxBytes: 64 * 1024 }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.orDie,
    )

/** `sh -c` for the one script the stand-in cases run, written as a test writes its answer. */
const script = 'printf "asked %s\\n" "$1"; echo "$SAID" >&2; exit 3'
const scriptAnswer: Answering = ({ args, env }) => Effect.succeed({ code: 3, stdout: `asked ${args.at(-1) ?? ''}\n`, stderr: `${env['SAID'] ?? ''}\n` })

const scratchRoot = Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix: 'notrecode-answered-programs-' }))

const worlds: ReadonlyArray<{ readonly name: string; readonly make: (origin: boolean) => Effect.Effect<World, unknown, Services> }> = [
  {
    name: 'the real programs',
    make: origin =>
      Effect.gen(function* () {
        const history = yield* realHistory({ root: yield* scratchRoot, origin })

        return { history, ask: askWith(yield* ChildProcessSpawner.ChildProcessSpawner) }
      }),
  },
  {
    name: 'the answers from memory',
    make: origin =>
      Effect.gen(function* () {
        const history = yield* memoryHistory({ root: yield* scratchRoot, origin })

        return { history, ask: askWith(yield* answeredPrograms({ ...history.programs, sh: scriptAnswer })) }
      }),
  },
]

/** main rewrote a.txt after two lines forked from it: `clean` adds a file, `clash` rewrites a.txt too. */
const forked = Effect.fn(function* (history: History) {
  const base = yield* history.commit({ files: { 'a.txt': 'one\n' }, message: 'base' })
  const first = yield* history.commit({ parent: base, files: { 'b.txt': 'b\n' }, message: 'feat: b\n\nChangelog: none' })
  const clean = yield* history.commit({ parent: first, files: { 'c.txt': 'c\n' }, message: 'feat: c' })
  const clash = yield* history.commit({ parent: base, files: { 'a.txt': 'line\n' }, message: 'clash' })
  const main = yield* history.commit({ parent: base, files: { 'a.txt': 'main\n' }, message: 'main' })
  yield* history.push('main', main)
  yield* history.push('l-clean', clean)

  return { base, clean, clash, main }
})

const absent = 'ff00ff00ff00'

const live = (body: Effect.Effect<void, unknown, Services>) => body.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe.each(worlds)('git, jj and sh: $name', ({ make }) => {
  it.live('name a commit by its branch, whole or in twelve digits, and refuse a name they do not have', () =>
    live(
      Effect.gen(function* () {
        const { history, ask } = yield* make(false)
        const { clean, main } = yield* forked(history)
        assert.match(clean, /^[0-9a-f]{40}$/u)
        const at = (...args: ReadonlyArray<string>) => ask('git', ['-C', history.repo, 'rev-parse', ...args])
        assert.deepInclude(yield* at('--short=12', 'origin/l-clean'), { exitCode: 0, stdout: `${clean.slice(0, 12)}\n`, stderr: '' })
        assert.deepInclude(yield* at('--verify', 'refs/remotes/origin/main'), { exitCode: 0, stdout: `${main}\n`, stderr: '' })
        const missing = { exitCode: 128, stdout: '', stderr: 'fatal: Needed a single revision\n' }
        assert.deepInclude(yield* at('--short=12', 'origin/none'), missing)
        assert.deepInclude(yield* at('--verify', 'refs/remotes/origin/none'), missing)
        // The same repo by its working folder and by its git folder.
        const verify = ['rev-parse', '--verify', 'refs/remotes/origin/main']
        assert.strictEqual((yield* ask('git', verify, { cwd: history.repo })).stdout, `${main}\n`)
        assert.strictEqual((yield* ask('git', ['--git-dir', `${history.repo}/.git`, ...verify])).stdout, `${main}\n`)
        assert.deepInclude(yield* ask('git', ['-C', `${history.repo}/none`, ...verify]), { exitCode: 128, stdout: '' })
      }),
    ),
  )

  it.live('merge a line onto main in memory, name the files of a conflict, and end alike for a commit they do not have', () =>
    live(
      Effect.gen(function* () {
        const { history, ask } = yield* make(false)
        const { base, clean, clash, main } = yield* forked(history)
        const merge = (...args: ReadonlyArray<string>) => ask('git', ['merge-tree', '--write-tree', ...args], { cwd: history.repo })
        const named = ['--name-only', '--no-messages']
        const both = yield* history.commit({ parent: clean, files: { 'a.txt': 'main\n' }, message: 'what the merge holds' })
        const tree = `${yield* history.treeOf(both)}\n`
        assert.deepInclude(yield* merge(main, clean), { exitCode: 0, stdout: tree })
        assert.deepInclude(yield* merge(...named, 'refs/remotes/origin/main', clean.slice(0, 12)), { exitCode: 0, stdout: tree })
        assert.deepInclude(yield* merge(base, clean), { exitCode: 0, stdout: `${yield* history.treeOf(clean)}\n` })
        const conflict = yield* merge(...named, 'refs/remotes/origin/main', clash)
        assert.strictEqual(conflict.exitCode, 1)
        assert.match(conflict.stdout, /^[0-9a-f]{40}\na\.txt\n$/u)
        assert.strictEqual((yield* merge(main, clash)).exitCode, 1)
        // The exit code of a conflict, though nothing was merged: only the empty stdout tells the two apart.
        const unknown = yield* merge(...named, 'refs/remotes/origin/main', absent)
        assert.deepInclude(unknown, { exitCode: 1, stdout: '', stderr: `merge-tree: ${absent} - not something we can merge\n` })
      }),
    ),
  )

  it.live('print the descriptions of a line, newest first, and refuse a range they cannot read', () =>
    live(
      Effect.gen(function* () {
        const { history, ask } = yield* make(false)
        yield* forked(history)
        const log = (range: string) => ask('git', ['-C', history.repo, 'log', '--format=%B%x00', range])
        assert.deepInclude(yield* log('refs/remotes/origin/main..refs/remotes/origin/l-clean'), {
          exitCode: 0,
          stdout: 'feat: c\n\0\nfeat: b\n\nChangelog: none\n\0\n',
        })
        assert.deepInclude(yield* log('refs/remotes/origin/main..refs/remotes/origin/main'), { exitCode: 0, stdout: '' })
        assert.deepInclude(yield* log('refs/remotes/origin/main..refs/remotes/origin/none'), { exitCode: 128, stdout: '' })
      }),
    ),
  )

  it.live('list the branches of origin a checkout holds among the ones asked for, by name, and leave out the rest', () =>
    live(
      Effect.gen(function* () {
        const { history, ask } = yield* make(false)
        const { clean, main } = yield* forked(history)
        yield* history.push('l-clean-2', main)
        const list = (...branches: ReadonlyArray<string>) =>
          ask('git', [
            '--git-dir',
            `${history.repo}/.git`,
            'for-each-ref',
            '--format=%(objectname) %(refname:strip=3)',
            ...branches.map(branch => `refs/remotes/origin/${branch}`),
          ])
        assert.deepInclude(yield* list('main', 'l-none', 'l-clean'), { exitCode: 0, stdout: `${clean} l-clean\n${main} main\n`, stderr: '' })
        assert.deepInclude(yield* list('l-none'), { exitCode: 0, stdout: '', stderr: '' })
      }),
    ),
  )

  it.live('ask origin for one branch or several: there, missing, and no origin to ask', () =>
    live(
      Effect.gen(function* () {
        const { history, ask } = yield* make(true)
        const { main, clean } = yield* forked(history)
        const remote = (repo: string, branch: string) => ask('git', ['-C', repo, 'ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`])
        assert.deepInclude(yield* remote(history.repo, 'l-clean'), { exitCode: 0, stdout: `${clean}\trefs/heads/l-clean\n` })
        assert.deepInclude(yield* remote(history.repo, 'l-none'), { exitCode: 2, stdout: '' })
        const several = (...names: ReadonlyArray<string>) =>
          ask('git', ['-C', history.repo, 'ls-remote', 'origin', ...names.map(branch => `refs/heads/${branch}`)])
        assert.deepInclude(yield* several('main', 'l-none', 'l-clean'), {
          exitCode: 0,
          stdout: `${clean}\trefs/heads/l-clean\n${main}\trefs/heads/main\n`,
        })
        assert.deepInclude(yield* several('l-none'), { exitCode: 0, stdout: '' })
        // A push leaves the branch as `<branch>@origin` too.
        assert.strictEqual((yield* ask('git', ['-C', history.repo, 'rev-parse', '--verify', 'refs/remotes/origin/l-clean'])).stdout, `${clean}\n`)
        const alone = yield* make(false)
        assert.deepInclude(yield* alone.ask('git', ['-C', alone.history.repo, 'ls-remote', '--exit-code', 'origin', 'refs/heads/main']), {
          exitCode: 128,
          stdout: '',
        })
      }),
    ),
  )

  it.live('name the git folder of a jj repo, and refuse a folder that is none', () =>
    live(
      Effect.gen(function* () {
        const { history, ask } = yield* make(false)
        const root = (cwd: string) => ask('jj', ['--no-pager', '--color=never', 'git', 'root', '--ignore-working-copy'], { cwd })
        assert.deepInclude(yield* root(history.repo), { exitCode: 0, stdout: `${history.repo}/.git\n` })
        assert.deepInclude(yield* root('/'), { exitCode: 1, stdout: '' })
        const email = yield* ask('jj', ['--no-pager', '--color=never', '-R', history.repo, '--ignore-working-copy', 'config', 'get', 'user.email'], {
          env: { JJ_CONFIG: history.jjConfig },
        })
        assert.deepInclude(email, { exitCode: 0, stdout: 't@t\n' })
      }),
    ),
  )

  it.live('hand a script its arguments and environment, and the caller its exit code and both outputs', () =>
    live(
      Effect.gen(function* () {
        const { ask } = yield* make(false)
        const ran = yield* ask('sh', ['-c', script, 'sh', 'l-line'], { env: { SAID: 'to stderr' } })
        assert.deepInclude(ran, { exitCode: 3, stdout: 'asked l-line\n', stderr: 'to stderr\n' })
      }),
    ),
  )
})

describe('a command no answer covers', () => {
  it.live('fails the test by name, also where the caller turns every failure into a default', () =>
    live(
      Effect.gen(function* () {
        const history = yield* memoryHistory({ root: yield* scratchRoot, origin: false })
        const ask = askWith(yield* answeredPrograms(history.programs))
        const base = yield* history.commit({ files: { 'a.txt': 'one\ntwo\n' }, message: 'base' })
        const [a, b] = yield* Effect.all([
          history.commit({ parent: base, files: { 'a.txt': 'uno\ntwo\n' }, message: 'first line' }),
          history.commit({ parent: base, files: { 'a.txt': 'one\ndue\n' }, message: 'second line' }),
        ])
        const cases = [
          ['git', ['gc'], 'no answer for this git command'],
          ['jj', ['log'], 'no answer for this jj command'],
          ['node', ['x.ts'], 'no answer for this program'],
          // git merges these two line by line, so an answer by whole files would be wrong.
          ['git', ['merge-tree', '--write-tree', a, b], 'both sides changed a.txt'],
        ] as const
        for (const [program, args, why] of cases) {
          const exit = yield* ask(program, args, { cwd: history.repo }).pipe(
            Effect.orElseSucceed(() => 'a default'),
            Effect.exit,
          )
          assert.include(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : 'it answered', why)
        }
      }),
    ),
  )
})
