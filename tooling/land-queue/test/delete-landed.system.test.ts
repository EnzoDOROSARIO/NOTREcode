import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { captureProcess } from '@notrecode/kernel/bounded-output'

/**
 * `tooling/land-queue/delete-landed.ts` is the queue's post-push hook against a scratch bare origin: a landed line's
 * branch and its autofix-*, agent-imp-* and relay-autofix-* companions go, another line's branches and main stay, a
 * missing one is no error, and with DELETE_LANDED_JJ_REPO the same names' local bookmarks are forgotten once origin
 * no longer has them.
 */

const script = new URL('../delete-landed.ts', import.meta.url).pathname

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

interface Captured {
  readonly ok: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-delete-landed-' })
  const origin = path.join(root, 'origin.git')
  const seed = path.join(root, 'seed')
  const config = path.join(root, 'jj-config.toml')
  yield* fs.writeFileString(config, '')
  const env = {
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
    JJ_USER: 't',
    JJ_EMAIL: 't@t',
    JJ_CONFIG: config,
  }
  const command = (input: {
    readonly cwd: string
    readonly command: string
    readonly args: ReadonlyArray<string>
    readonly env?: Readonly<Record<string, string>> | undefined
  }): Effect.Effect<Captured, never, ChildProcessSpawner.ChildProcessSpawner> =>
    captureProcess({
      command: input.command,
      args: input.args,
      cwd: input.cwd,
      env: { ...env, ...input.env },
      timeout: '60 seconds',
      maxBytes: 1024 * 1024,
    }).pipe(
      Effect.map(value => ({
        ok: value.exitCode === 0,
        exitCode: value.exitCode ?? -1,
        stdout: value.stdout,
        stderr: value.stderr,
      })),
      Effect.orElseSucceed(() => ({ ok: false, exitCode: -1, stdout: '', stderr: '' })),
    )
  const git = (cwd: string, args: ReadonlyArray<string>) => command({ cwd, command: 'git', args })
  const jj = (cwd: string, args: ReadonlyArray<string>) => command({ cwd, command: 'jj', args })
  yield* fs.makeDirectory(seed, { recursive: true })
  yield* git(root, ['init', '-q', '--bare', '-b', 'main', origin])
  yield* git(seed, ['init', '-q', '-b', 'main'])
  yield* fs.writeFileString(path.join(seed, 'a'), 'a\n')
  yield* git(seed, ['add', 'a'])
  yield* git(seed, ['commit', '-qm', 'base'])
  yield* git(seed, ['remote', 'add', 'origin', origin])
  yield* git(seed, ['push', '-q', 'origin', 'main'])
  const run = (args: ReadonlyArray<string>, options: { readonly env?: Readonly<Record<string, string>> } = {}) =>
    command({ cwd: seed, command: process.execPath, args: [script, ...args], env: options.env })
  const heads = () =>
    Effect.gen(function* () {
      const listed = yield* git(origin, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
      assert.strictEqual(listed.exitCode, 0, listed.stderr)

      return listed.stdout.trim().split('\n').filter(Boolean).toSorted()
    })
  const push = (branches: ReadonlyArray<string>) =>
    Effect.forEach(branches, branch => git(seed, ['push', '-q', 'origin', `main:refs/heads/${branch}`]), { discard: true })

  return { fs, path, root, seed, git, jj, run, heads, push }
})

describe('delete-landed', () => {
  it.effect('deletes the landed line and its companions and skips missing, main and unreachable remotes', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, seed, run, heads, push } = yield* fixture
        yield* push(['l-one', 'autofix-l-one', 'agent-imp-l-one', 'relay-autofix-l-one', 'l-two', 'autofix-l-two'])
        const deleted = yield* run(['origin', 'l-one', 'l-gone', 'main'])
        assert.strictEqual(deleted.exitCode, 0, deleted.stderr)
        assert.strictEqual(deleted.stdout.trim(), 'DELETED l-one autofix-l-one agent-imp-l-one relay-autofix-l-one')
        assert.deepStrictEqual(yield* heads(), ['autofix-l-two', 'l-two', 'main'])

        const again = yield* run(['origin', 'l-one'])
        assert.strictEqual(again.exitCode, 0, again.stderr)
        assert.strictEqual(again.stdout.trim(), '')

        const missing = yield* run([path.join(path.dirname(seed), 'missing.git'), 'l-two'])
        assert.strictEqual(missing.exitCode, 0)
        assert.match(missing.stdout, /^DELETE_FAILED ls-remote /u)

        const usage = yield* run([])
        assert.strictEqual(usage.exitCode, 2)
        assert.match(usage.stderr, /usage: delete-landed\.ts <remote>/u)
        assert.isTrue(yield* fs.exists(path.join(seed, 'a')))
      }),
    ),
  )

  it.live('forgets the same local jj bookmarks once the remote side is clean, leaving other lines alone', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, root, seed, git, jj, run, heads, push } = yield* fixture
        yield* push(['l-a', 'autofix-l-a', 'l-other'])
        const local = path.join(root, 'local')
        yield* fs.makeDirectory(local)
        const init = yield* jj(local, ['git', 'init'])
        assert.strictEqual(init.exitCode, 0, init.stderr)
        for (const bookmark of ['l-a', 'autofix-l-a', 'l-other']) {
          const created = yield* jj(local, ['bookmark', 'create', bookmark, '-r', '@'])
          assert.strictEqual(created.exitCode, 0, created.stderr)
        }
        const outcome = yield* run(['origin', 'l-a'], { env: { DELETE_LANDED_JJ_REPO: local } })
        assert.strictEqual(outcome.exitCode, 0, outcome.stderr)
        assert.deepStrictEqual(outcome.stdout.trim().split('\n'), ['DELETED l-a autofix-l-a', 'FORGOT l-a autofix-l-a'])
        assert.deepStrictEqual(yield* heads(), ['l-other', 'main'])
        const bookmarks = yield* jj(local, ['bookmark', 'list', '-T', 'name ++ "\\n"'])
        assert.strictEqual(bookmarks.exitCode, 0, bookmarks.stderr)
        assert.deepStrictEqual(bookmarks.stdout.trim().split('\n'), ['l-other'])
        const remote = yield* git(seed, ['ls-remote', '--heads', 'origin'])
        assert.strictEqual(remote.exitCode, 0, remote.stderr)
        assert.notInclude(remote.stdout, 'refs/heads/l-a')
      }),
    ),
  )
})
