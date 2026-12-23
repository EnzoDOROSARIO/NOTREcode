import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { captureProcess } from '@notrecode/kernel/bounded-output'

/**
 * `tooling/land-queue/land-project.sh` lands a repository that has nothing of NOTREcode in it. Each case runs the real
 * script on a scratch origin and clone, with a check command that is red when a file named `red-*` is in the tree, and
 * reads what the queue host reads: the `LANDED` and `VERDICT` lines, and the commit left on `_lander`.
 */
const script = new URL('../land-project.sh', import.meta.url).pathname
const identity = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }

/** Runs git in a folder as the test author and answers what it printed. */
const gitRunner = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return (cwd: string, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore', env: identity, extendEnv: true }))
      const out = yield* Stream.mkString(Stream.decodeText(handle.stdout))
      yield* handle.exitCode

      return out.trim()
    }).pipe(Effect.scoped)
})

/** A scratch origin and the lander's clone of it, one commit on main in both; neither starts git's detached maintenance. */
const repositories = Effect.fn('land-project repositories')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const git = yield* gitRunner
  const origin = path.join(root, 'origin.git')
  const lander = path.join(root, 'lander')
  const quiet = '[maintenance]\n\tauto = false\n[receive]\n\tautogc = false\n'
  yield* git(root, ['init', '-q', '--bare', '--template=', '-b', 'main', origin])
  yield* git(root, ['init', '-q', '--template=', '-b', 'main', lander])
  yield* fs.writeFileString(path.join(origin, 'config'), quiet, { flag: 'a' })
  yield* fs.writeFileString(
    path.join(lander, '.git', 'config'),
    `${quiet}[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
    { flag: 'a' },
  )
  yield* fs.writeFileString(path.join(lander, 'a.txt'), 'a\n')
  yield* git(lander, ['add', '-A'])
  yield* git(lander, ['commit', '-qm', 'base'])
  yield* git(lander, ['push', '-q', 'origin', 'main'])

  return { origin, lander }
})

const checks = 'for f in red-*; do [ -e "$f" ] && { echo "running"; echo "Error: $f is red"; exit 1; }; done; echo fine'

const project = (check = checks) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const git = yield* gitRunner
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-land-project-' })
    const { origin, lander } = yield* repositories(root)
    const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
    const conf = path.join(root, 'lander.conf')
    const keys = { CLONE: lander, WT: path.join(root, 'wt'), GATES: path.join(root, 'gates'), GATE_LOGS: path.join(root, 'logs'), CHECKS: check }
    yield* fs.writeFileString(
      conf,
      `${Object.entries(keys)
        .map(([key, value]) => `LANDER_${key}=${quoted(value)}`)
        .join('\n')}\n`,
    )
    /** A branch of one commit over `from`, pushed. */
    const branch = (name: string, files: Readonly<Record<string, string>>, from = 'main') =>
      Effect.gen(function* () {
        yield* git(lander, ['checkout', '-q', '-B', name, from])
        for (const [file, text] of Object.entries(files)) yield* fs.writeFileString(path.join(lander, file), text)
        yield* git(lander, ['add', '-A'])
        yield* git(lander, ['commit', '-qm', name])
        yield* git(lander, ['push', '-q', 'origin', `${name}:${name === 'main-next' ? 'main' : name}`])
        yield* git(lander, ['checkout', '-q', '--detach'])
      })
    const land = (branches: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
      captureProcess({
        command: 'bash',
        args: [script, ...branches],
        cwd: root,
        env: {
          LANDER_CONFIG: conf,
          LANDQ_TOKEN: 'tok',
          LAND_LOCK: path.join(root, 'lock'),
          ...identity,
          ...env,
        },
        timeout: '30 seconds',
        maxBytes: 1024 * 1024,
      }).pipe(
        Effect.map(ran => ({
          code: ran.exitCode ?? -1,
          output: ran.stdout,
          landed: ran.stdout.split('\n').filter(line => line.startsWith('LANDED ')),
          verdicts: ran.stdout.split('\n').filter(line => line.startsWith('VERDICT ')),
        })),
      )
    const treeOf = (sha: string) => Effect.map(git(lander, ['ls-tree', '--name-only', sha]), text => text.split('\n'))

    return { fs, path, root, git, origin, lander, keys, branch, land, treeOf }
  })

const run = <E>(effect: Effect.Effect<void, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const shaOf = (line: string | undefined) => line?.split(' ')[2] ?? ''

describe.concurrent('land-project', () => {
  it.live('checks a stack once and names the one verified commit, which it does not push', () =>
    run(
      Effect.gen(function* () {
        const t = yield* project()
        const main = yield* t.git(t.origin, ['rev-parse', 'main'])
        yield* t.branch('l-one', { 'one.txt': '1\n' })
        yield* t.branch('l-two', { 'two.txt': '2\n' })
        // Built on l-one: only its own commit is replayed.
        yield* t.branch('l-three', { 'three.txt': '3\n' }, 'l-one')
        const ran = yield* t.land(['l-one', 'l-two', 'l-three', 'l-gone'])
        assert.strictEqual(ran.code, 0, ran.output)
        assert.strictEqual(ran.landed.length, 1, ran.output)
        const sha = shaOf(ran.landed[0])
        assert.strictEqual(ran.landed[0], `LANDED tok ${sha}`)
        assert.deepStrictEqual(yield* t.treeOf(sha), ['a.txt', 'one.txt', 'three.txt', 'two.txt'])
        assert.strictEqual(yield* t.git(t.lander, ['rev-list', '--count', `${main}..${sha}`]), '3')
        assert.strictEqual(ran.verdicts[0], 'VERDICT agent-imp-l-gone NOT_PUSHED no origin/l-gone')
        assert.match(ran.verdicts[1] ?? '', new RegExp(`^VERDICT agent-imp-l-one READY \\(git batch of 3\\) ${sha} gate \\d+m\\d\\ds$`, 'u'))
        assert.strictEqual(yield* t.git(t.origin, ['rev-parse', 'main']), main, 'the queue host pushes, never the lander')
        // Once it is on main, the same line has nothing left to land.
        yield* t.git(t.lander, ['push', '-q', 'origin', `${sha}:main`])
        assert.deepStrictEqual((yield* t.land(['l-one'])).verdicts, ['VERDICT agent-imp-l-one NO_TIP agent-imp-l-one (already on main)'])
      }),
    ),
  )

  it.live('a red line in a batch is refused alone with its first error, its log and its rerun, and the others land', () =>
    run(
      Effect.gen(function* () {
        const t = yield* project()
        yield* t.branch('l-one', { 'one.txt': '1\n' })
        yield* t.branch('l-bad', { 'red-x': 'x\n' })
        yield* t.branch('l-two', { 'two.txt': '2\n' })
        const ran = yield* t.land(['l-one', 'l-bad', 'l-two'])
        assert.match(ran.output, /^BATCH_FAILED gate=checks Error: red-x is red; bisecting 3 into 1\+2$/mu)
        const refused = ran.verdicts.filter(line => line.includes('NOT_PUSHED'))
        assert.strictEqual(refused.length, 1, ran.output)
        assert.match(
          refused[0] ?? '',
          /^VERDICT agent-imp-l-bad NOT_PUSHED agent-imp-l-bad culprit-of-batch=3 gate=checks first=Error: red-x is red gate \d+m\d\ds log=\S+ repro=[0-9a-f]{40} for f in /u,
        )
        const log = /log=(\S+)/u.exec(refused[0] ?? '')?.[1] ?? ''
        assert.include(yield* t.fs.readFileString(log), 'Error: red-x is red')
        const ready = ran.verdicts.filter(line => line.includes(' READY '))
        assert.deepStrictEqual(
          ready.map(line => line.split(' ')[1]),
          ['agent-imp-l-one', 'agent-imp-l-two'],
        )
        assert.notInclude(yield* t.treeOf(shaOf(ran.landed.at(-1))), 'red-x')
      }),
    ),
  )

  it.live('names the files of a conflict, and queues again a line that only clashes with one staged before it', () =>
    run(
      Effect.gen(function* () {
        const t = yield* project()
        yield* t.branch('l-old', { 'a.txt': 'old\n' })
        yield* t.branch('l-peer', { 'b.txt': 'peer\n' })
        yield* t.branch('l-late', { 'b.txt': 'late\n' })
        yield* t.branch('main-next', { 'a.txt': 'main moved\n' })
        const ran = yield* t.land(['l-old', 'l-peer', 'l-late'])
        assert.match(ran.output, /^VERDICT agent-imp-l-old CONFLICTS a\.txt \(with main [0-9a-f]+\)/mu)
        assert.match(ran.output, /^VERDICT agent-imp-l-late PEER_CONFLICT b\.txt \(with l-peer\)/mu)
        assert.match(ran.output, /^VERDICT agent-imp-l-peer READY /mu)
      }),
    ),
  )

  it.live("a project's own output never reads as a verdict, and its checks do not see the gate's token", () =>
    run(
      Effect.gen(function* () {
        // The planted fault: checks that print the lines the queue host acts on, then fail.
        const t = yield* project(
          'echo "LANDED ${LANDQ_TOKEN:-none} $(git rev-parse HEAD)"; echo "VERDICT agent-imp-l-one READY (git batch of 1) x gate 0m01s"; exit 3',
        )
        yield* t.branch('l-one', { 'one.txt': '1\n' })
        const ran = yield* t.land(['l-one'])
        assert.deepStrictEqual(ran.landed, [], ran.output)
        assert.strictEqual(ran.verdicts.length, 1)
        assert.include(ran.verdicts[0], ' NOT_PUSHED ')
        assert.include(ran.output, '| LANDED none ')
      }),
    ),
  )

  it.live('lands on the branch the queue names', () =>
    run(
      Effect.gen(function* () {
        const t = yield* project()
        yield* t.branch('develop', { 'develop.txt': 'd\n' })
        yield* t.branch('l-one', { 'one.txt': '1\n' }, 'develop')
        const ran = yield* t.land(['l-one'], { LANDQ_BASE: 'develop' })
        assert.strictEqual(yield* t.git(t.lander, ['rev-parse', `${shaOf(ran.landed[0])}^`]), yield* t.git(t.origin, ['rev-parse', 'develop']))
      }),
    ),
  )

  it.live('trouble of the host queues the line again: no config, checks that end with 75, a folder that is not its worktree', () =>
    run(
      Effect.gen(function* () {
        const t = yield* project('echo "no space left"; exit 75')
        yield* t.branch('l-one', { 'one.txt': '1\n' })
        const none = yield* t.land(['l-one'], { LANDER_CONFIG: t.path.join(t.root, 'none.conf') })
        assert.strictEqual(none.code, 78)
        assert.match(none.verdicts[0] ?? '', /^VERDICT agent-imp-l-one HOST_FAILED missing-config: \S+none\.conf does not exist/u)
        assert.match(
          (yield* t.land(['l-one'])).verdicts[0] ?? '',
          /^VERDICT agent-imp-l-one HOST_FAILED the checks ended with 75, this host's fault: no space left/u,
        )

        // The worktree is reset and cleaned at every stage: another repository there keeps its files.
        const foreign = yield* project()
        yield* foreign.branch('l-one', { 'one.txt': '1\n' })
        yield* foreign.git(foreign.root, ['init', '-q', foreign.keys.WT])
        const kept = foreign.path.join(foreign.keys.WT, 'kept.txt')
        yield* foreign.fs.writeFileString(kept, 'mine\n')
        assert.match((yield* foreign.land(['l-one'])).verdicts[0] ?? '', / HOST_FAILED LANDER_WT \S+ is not a worktree of /u)
        assert.strictEqual(yield* foreign.fs.readFileString(kept), 'mine\n')
      }),
    ),
  )
})
