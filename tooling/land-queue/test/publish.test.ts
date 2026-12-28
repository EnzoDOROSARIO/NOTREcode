import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { publishConditionally } from '../publish.ts'

/**
 * The one conditional publisher (refusal-2pct M4): every writer that is not the queue publishes through a compare-and-
 * swap on main's tip — the exact parent its candidate was verified against — and proves the push by reading the remote
 * again. A tip that moved, a candidate that does not contain the expected parent, an unreachable origin and a refused
 * push all publish nothing; a dry run says what would happen and touches nothing.
 */

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-publish-' })
  const run = (cwd: string, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make('git', [...args], {
          cwd,
          stdin: 'ignore',
          stderr: 'ignore',
          env: { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
          extendEnv: true,
        }),
      )
      const out = yield* Stream.mkString(Stream.decodeText(handle.stdout))
      const code = yield* handle.exitCode
      if (code !== 0) return yield* Effect.die(`git ${args.join(' ')} exited ${code} in ${cwd}`)

      return out.trim()
    }).pipe(Effect.scoped)
  const origin = path.join(root, 'origin.git')
  const writer = path.join(root, 'writer')
  const other = path.join(root, 'other')
  yield* fs.makeDirectory(root, { recursive: true })
  // `-b main`: without it the bare remote's HEAD is the host git's `init.defaultBranch`, and a host that defaults to
  // `master` clones an unchecked-out origin whose `main` cannot receive the fixture's commits (non-fast-forward).
  yield* run(root, ['init', '-q', '--bare', '-b', 'main', origin])
  yield* run(root, ['init', '-q', '-b', 'main', writer])
  yield* run(writer, ['config', 'user.email', 't@t'])
  yield* run(writer, ['config', 'user.name', 't'])
  yield* fs.writeFileString(path.join(writer, 'a.txt'), 'a\n')
  yield* run(writer, ['add', '-A'])
  yield* run(writer, ['commit', '-qm', 'base'])
  yield* run(writer, ['remote', 'add', 'origin', origin])
  yield* run(writer, ['push', '-q', 'origin', 'main'])
  yield* run(root, ['clone', '-q', origin, other])
  /** A new commit on the writer's main; returns its sha (the candidate, its parent being the current tip). */
  const candidate = (file: string) =>
    Effect.gen(function* () {
      yield* run(writer, ['checkout', '-qB', 'main'])
      yield* fs.writeFileString(path.join(writer, file), `${file}\n`)
      yield* run(writer, ['add', '-A'])
      yield* run(writer, ['commit', '-qm', file])
      return yield* run(writer, ['rev-parse', 'HEAD'])
    })
  /** A commit another writer lands first, on top of origin's main. */
  const landFirst = (file: string) =>
    Effect.gen(function* () {
      yield* run(other, ['checkout', '-qB', 'main'])
      yield* fs.writeFileString(path.join(other, file), `${file}\n`)
      yield* run(other, ['add', '-A'])
      yield* run(other, ['commit', '-qm', file])
      yield* run(other, ['push', '-q', 'origin', 'main'])
      return yield* run(other, ['rev-parse', 'HEAD'])
    })
  const originMain = () => run(origin, ['rev-parse', 'main'])
  const publish = (input: { readonly expected: string; readonly candidate: string; readonly repo?: string; readonly dryRun?: boolean }) =>
    publishConditionally({
      repo: input.repo ?? writer,
      expected: input.expected,
      candidate: input.candidate,
      dryRun: input.dryRun ?? false,
    })

  return { fs, path, run, root, origin, writer, other, candidate, landFirst, originMain, publish }
})

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('land-queue publish', () => {
  it.effect('publishes a verified candidate when the tip is still its expected parent', () =>
    live(
      Effect.gen(function* () {
        const { candidate, originMain, publish } = yield* fixture
        const expected = yield* originMain()
        const sha = yield* candidate('b.txt')
        const outcome = yield* publish({ expected, candidate: sha })
        assert.strictEqual(outcome.verdict, 'published')
        assert.strictEqual(yield* originMain(), sha)
      }),
    ),
  )

  it.effect('refuses a tip that moved instead of landing on top of it', () =>
    live(
      Effect.gen(function* () {
        const { candidate, landFirst, originMain, publish } = yield* fixture
        const expected = yield* originMain()
        const sha = yield* candidate('c.txt')
        const first = yield* landFirst('d.txt')
        const outcome = yield* publish({ expected, candidate: sha })
        assert.strictEqual(outcome.verdict, 'drift')
        assert.strictEqual(outcome.tip, first)
        assert.strictEqual(yield* originMain(), first, 'the loser pushed nothing')
      }),
    ),
  )

  it.effect('refuses a candidate that does not contain the expected parent', () =>
    live(
      Effect.gen(function* () {
        const { candidate, landFirst, originMain, publish } = yield* fixture
        const sha = yield* candidate('e.txt')
        const first = yield* landFirst('f.txt')
        const outcome = yield* publish({ expected: first, candidate: sha })
        assert.strictEqual(outcome.verdict, 'not-fast-forward')
        assert.strictEqual(yield* originMain(), first)
      }),
    ),
  )

  it.effect('says unknown, and pushes nothing, when origin cannot be read', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, root, run, writer, publish } = yield* fixture
        const expected = yield* run(writer, ['rev-parse', 'HEAD'])
        const missing = path.join(root, 'gone.git')
        yield* fs.makeDirectory(missing, { recursive: true })
        yield* run(missing, ['init', '-q', '--bare'])
        yield* run(writer, ['remote', 'set-url', 'origin', missing])
        const outcome = yield* publish({ expected, candidate: expected })
        assert.strictEqual(outcome.verdict, 'unknown')
        assert.strictEqual(yield* fs.exists(path.join(missing, 'refs', 'heads', 'main')), false)
      }),
    ),
  )

  it.effect('a dry run says it would publish and pushes nothing', () =>
    live(
      Effect.gen(function* () {
        const { candidate, originMain, publish } = yield* fixture
        const expected = yield* originMain()
        const sha = yield* candidate('g.txt')
        const outcome = yield* publish({ expected, candidate: sha, dryRun: true })
        assert.strictEqual(outcome.verdict, 'would-publish')
        assert.strictEqual(yield* originMain(), expected)
      }),
    ),
  )

  it.effect('a refused push publishes nothing and keeps the remote where it was', () =>
    live(
      Effect.gen(function* () {
        const { candidate, fs, path, origin, originMain, publish } = yield* fixture
        const expected = yield* originMain()
        const sha = yield* candidate('h.txt')
        const hook = path.join(origin, 'hooks', 'pre-receive')
        yield* fs.writeFileString(hook, '#!/bin/sh\nexit 1\n')
        yield* fs.chmod(hook, 0o755)
        const outcome = yield* publish({ expected, candidate: sha })
        assert.strictEqual(outcome.verdict, 'push-refused')
        assert.strictEqual(yield* originMain(), expected)
      }),
    ),
  )

  it.effect('reads own_authors from the host landq.conf and names it in a refusal', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, run, writer, originMain, publish } = yield* fixture
        const expected = yield* originMain()
        yield* run(writer, ['checkout', '-qB', 'main'])
        yield* fs.writeFileString(path.join(writer, 'grace.txt'), 'grace\n')
        yield* run(writer, ['add', '-A'])
        yield* run(writer, ['commit', '-qm', 'feat: grace', '--author', 'Grace <grace@example.com>'])
        const sha = yield* run(writer, ['rev-parse', 'HEAD'])

        const refused = yield* publish({ expected, candidate: sha })
        assert.strictEqual(refused.verdict, 'pull-request')
        assert.include(refused.detail, 'add their address to own_authors.')

        const confDir = path.join(writer, 'tooling/land-queue')
        yield* fs.makeDirectory(confDir, { recursive: true })
        yield* fs.writeFileString(path.join(confDir, 'landq.conf'), 'own_authors=grace@example.com\n')
        const ok = yield* publish({ expected, candidate: sha })
        assert.strictEqual(ok.verdict, 'published')
        assert.strictEqual(yield* originMain(), sha)
      }),
    ),
  )
})
