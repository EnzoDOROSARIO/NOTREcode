import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { CheckoutUpdate } from '../src/checkout-update.ts'
import { Sources } from '../src/sources.ts'

/**
 * Update maocode against real git (owner round 9): an "origin" repository that gains revisions and the checkout cloned
 * from it, as the live server's. The checkout reads what it is behind without fetching, fetches on request, and
 * fast-forwards only when it can do so without touching local work.
 */

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({
    command: 'git',
    args: ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    cwd,
    hint: 'git is required for this test',
  })

const commit = (repository: string, file: string, message: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(repository, file), `${message}\n`)
    yield* git(repository, 'add', '.')
    yield* git(repository, 'commit', '--quiet', '-m', message)
  })

/** An origin with one revision and a checkout of it, plus `later` revisions origin gains after the clone. */
const fixture = (later: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-update-' })
    const origin = path.join(root, 'origin')
    const checkout = path.join(root, 'checkout')
    yield* fs.makeDirectory(origin)
    yield* git(origin, 'init', '--quiet', '--initial-branch=main')
    yield* commit(origin, 'README.md', 'chore: first revision')
    yield* git(root, 'clone', '--quiet', origin, checkout)
    for (const [index, message] of later.entries()) yield* commit(origin, `file-${index}.txt`, message)
    return { origin, checkout }
  })

const make = (checkout: string | null) => CheckoutUpdate.make({ checkout, remote: 'origin', branch: 'main' })

describe('Update maocode: the checkout it runs from', () => {
  it.effect(
    'reads nothing new until fetched, lists the fetched revisions newest first, then fast-forwards onto them',
    () =>
      Effect.gen(function* () {
        const { checkout } = yield* fixture(['feat: one', 'fix: two', 'docs: three'])
        const update = yield* make(checkout)

        // Reading never fetches: the clone's view of origin is still the first revision.
        const before = yield* update.status()
        assert.strictEqual(before.behind, 0)
        assert.isFalse(before.canApply)
        assert.strictEqual(before.checkout?.vcs, 'git')

        const fetched = yield* update.fetch()
        assert.strictEqual(fetched.behind, 3)
        assert.strictEqual(fetched.ahead, 0)
        assert.deepStrictEqual(
          fetched.incoming.map(revision => [revision.subject, revision.author]),
          [
            ['docs: three', 'Ada'],
            ['fix: two', 'Ada'],
            ['feat: one', 'Ada'],
          ],
        )
        assert.strictEqual(fetched.files, 3)
        assert.isFalse(fetched.installs)
        assert.isTrue(fetched.canApply)
        assert.isNull(fetched.blocked)
        assert.isNotNull(fetched.fetchedAt)
        assert.include(fetched.commands.join('\n'), 'git merge --ff-only origin/main')

        const applied = yield* update.apply()
        assert.strictEqual(applied.count, 3)
        assert.notStrictEqual(applied.from, applied.to)
        assert.strictEqual(applied.status.behind, 0)
        assert.include(applied.next.join('\n'), 'mao serve restart')
        assert.strictEqual(yield* git(checkout, 'rev-parse', 'HEAD'), yield* git(checkout, 'rev-parse', 'origin/main'))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.effect(
    'refuses to update over uncommitted edits or a diverged history, and says how to update by hand',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { checkout } = yield* fixture(['feat: upstream'])
        const update = yield* make(checkout)
        yield* fs.writeFileString(path.join(checkout, 'README.md'), 'a local edit\n')
        const dirty = yield* update.fetch()
        assert.isFalse(dirty.canApply)
        assert.include(dirty.blocked ?? '', 'uncommitted edits')
        const refused = yield* Effect.flip(update.apply())
        assert.include(refused.message, 'uncommitted edits')
        assert.strictEqual(yield* fs.readFileString(path.join(checkout, 'README.md')), 'a local edit\n')

        yield* commit(checkout, 'local.txt', 'feat: local work')
        const diverged = yield* update.status()
        assert.strictEqual(diverged.ahead, 1)
        assert.strictEqual(diverged.behind, 1)
        assert.isFalse(diverged.canApply)
        assert.include(diverged.blocked ?? '', '1 revision origin/main does not')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.effect(
    'says what updates an installation that runs from no checkout or a missing one, and that a jj checkout updates by hand',
    () =>
      Effect.gen(function* () {
        const none = yield* make(null)
        const status = yield* none.status()
        assert.isNull(status.checkout)
        assert.include(status.unavailable ?? '', 'mao upgrade')
        assert.strictEqual((yield* Effect.flip(none.apply())).hint, 'Run `mao upgrade` for this kind of install.')
        // A configured checkout that is not there names the setting that points at it.
        const gone = yield* (yield* make('/nonexistent/maocode')).status()
        assert.include(gone.unavailable ?? '', 'mao config set plugin-manager.updates')

        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { checkout } = yield* fixture(['feat: upstream'])
        yield* git(checkout, 'fetch', '--quiet', 'origin', 'main')
        yield* fs.makeDirectory(path.join(checkout, '.jj'))
        const jj = yield* (yield* make(checkout)).status()
        assert.strictEqual(jj.checkout?.vcs, 'jj')
        assert.strictEqual(jj.behind, 1)
        assert.isFalse(jj.canApply)
        assert.include(jj.blocked ?? '', 'jj repository')
        assert.include(jj.commands.join('\n'), 'jj git fetch --remote origin')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  /**
   * Panel audit 2026-12-05: a test host ran maocode from an unpacked directory, and the panel's headline was git's raw
   * `rev-parse` failure. A directory that is not a checkout answers as `unavailable`, with the setting that names one.
   */
  it.effect(
    'answers a directory that is not a git checkout as unavailable with the next step, never as a git failure',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-update-plain-' })
        const update = yield* make(directory)
        const status = yield* update.status()
        assert.isNull(status.checkout)
        assert.isFalse(status.canApply)
        assert.include(status.unavailable ?? '', 'is not a git checkout')
        assert.include(status.unavailable ?? '', 'mao config set plugin-manager.updates')
        assert.notInclude(status.unavailable ?? '', 'rev-parse')
        const fetched = yield* update.fetch()
        assert.strictEqual(fetched.unavailable, status.unavailable)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  /**
   * Owner r26 #5: Settings › General names the version, the commit (linked) and when it was made, from one operation.
   * Panels walk: the page came from the release repository whatever the checkout followed, so it is derived from the
   * remote the checkout follows now, and stays plain when that remote is not GitHub.
   */
  it.effect(
    'names the version, the checkout commit with the page of the remote it follows, and its time',
    () =>
      Effect.gen(function* () {
        const { checkout } = yield* fixture([])
        const head = yield* git(checkout, 'rev-parse', 'HEAD')
        // The fixture's origin is a path on this machine: there is no page to open, so the id is plain text.
        const local = yield* (yield* make(checkout)).version()
        assert.strictEqual(local.source, 'checkout')
        assert.strictEqual(local.commit, head)
        assert.isNull(local.commitUrl)
        assert.isNull((yield* (yield* make(checkout)).status()).checkout?.repositoryUrl)

        yield* git(checkout, 'remote', 'set-url', 'origin', 'git@github.com:astahmer/maocode.git')
        const github = yield* make(checkout)
        assert.strictEqual((yield* github.status()).checkout?.repositoryUrl, 'https://github.com/astahmer/maocode')
        const version = yield* github.version()
        assert.strictEqual(version.commitUrl, `https://github.com/astahmer/maocode/commit/${head}`)
        assert.match(version.releasedAt ?? '', /^\d{4}-\d{2}-\d{2}T/u)
        assert.match(version.version, /^\d+\.\d+\.\d+/u)
        const none = yield* (yield* make(null)).version()
        assert.deepStrictEqual([none.source, none.commit, none.commitUrl, none.releasedAt], ['unknown', null, null, null])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  /** Every shape a checkout's remote takes, and the two that name no GitHub page. */
  it.effect('derives the repository page from the remote a checkout follows, and nothing off GitHub', () =>
    Effect.sync(() => {
      const page = 'https://github.com/astahmer/maocode'
      assert.strictEqual(CheckoutUpdate.webRepository('git@github.com:astahmer/maocode.git'), page)
      assert.strictEqual(CheckoutUpdate.webRepository('https://github.com/astahmer/maocode.git'), page)
      assert.strictEqual(CheckoutUpdate.webRepository('https://github.com/astahmer/maocode'), page)
      assert.strictEqual(CheckoutUpdate.webRepository('ssh://git@github.com/astahmer/maocode.git'), page)
      assert.strictEqual(CheckoutUpdate.webRepository('git://github.com/astahmer/maocode.git/'), page)
      assert.isNull(CheckoutUpdate.webRepository('git@gitlab.com:astahmer/maocode.git'))
      assert.isNull(CheckoutUpdate.webRepository('/srv/maocode'))
      assert.isNull(CheckoutUpdate.webRepository(''))
    }),
  )
})
