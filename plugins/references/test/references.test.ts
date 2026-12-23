import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { instructionsPlugin, instructionsResolve } from '@notrecode/instructions'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { agent } from '@notrecode/kernel-test/invocation'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { kindOf, promptText } from '../src/library.ts'
import { referencesAttach, referencesDetach, referencesList, referencesPlugin, referencesRemove, referencesSave } from '../src/index.ts'

/** An absolute git binary (a PATH lookup can stall on this machine); the clone test is skipped without it. */
const git = '/usr/bin/git'
const hasGit = await Effect.runPromise(FileSystem.FileSystem.use(fs => fs.exists(git)).pipe(Effect.provide(NodeServices.layer)))

const inThread = (thread: string): Invocation => agent('agent:coder', { scope: { thread }, correlationId: thread })

/** One git command in `cwd`, with no user config read and the exit code asserted. */
const gitRun = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(git, args, { cwd, stdin: 'ignore', env: { GIT_CONFIG_GLOBAL: '/dev/null' }, extendEnv: true }))
      const [code] = yield* Effect.all([handle.exitCode, Stream.runDrain(handle.stdout), Stream.runDrain(handle.stderr)], { concurrency: 'unbounded' })
      assert.strictEqual(Number(code), 0, args.join(' '))
    }),
  )

/** A one-commit repository at `at` holding `README.md` with `content`. */
const makeRepository = (at: string, content: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(at, 'README.md'), content)
    yield* gitRun(at, 'init', '-q', '-b', 'main')
    yield* gitRun(at, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.')
    yield* gitRun(at, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'docs')
  })

/** A temp root with a docs directory, a database file, a project (cwd for instructions) and a clones folder. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-references-' }))
  const docs = path.join(root, 'docs')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(docs)
  yield* fs.makeDirectory(path.join(project, '.git'), { recursive: true })
  yield* fs.writeFileString(path.join(docs, 'README.md'), '# docs\n')

  return { root, docs, project, database: path.join(root, 'references.db'), clones: path.join(root, 'clones') }
})

/** Instructions see no user files: `home` points at the temp root and no global roots are read. */
const plugins = (clones: string, root: string) => [
  instructionsPlugin({ home: root, globalRoots: [] }),
  referencesPlugin({ clonesDirectory: clones, home: root }),
]

describe('references: ported pure logic', () => {
  it('tells a git URL from a directory and refuses a relative path', () => {
    assert.strictEqual(kindOf('https://github.com/anomalyco/opencode'), 'git')
    assert.strictEqual(kindOf('git@github.com:astahmer/dshfiles.git'), 'git')
    assert.strictEqual(kindOf('file:///tmp/repo'), 'git')
    assert.strictEqual(kindOf('/Users/me/docs'), 'directory')
    assert.strictEqual(kindOf('~/dev/notes'), 'directory')
    assert.strictEqual(kindOf('relative/path'), undefined)
  })

  it('names each attached reference with its path and origin, and nothing when none is attached', () => {
    assert.strictEqual(promptText([]), '')
    const text = promptText([
      { name: 'docs', kind: 'directory', source: '/d', ref: null, path: '/d', description: 'API docs', createdAt: 0 },
      { name: 'oc', kind: 'git', source: 'https://x/oc', ref: 'dev', path: '/c/oc', description: null, createdAt: 0 },
    ])
    assert.include(text, 'never edit them')
    assert.include(text, '- docs: /d — API docs')
    assert.include(text, '- oc: /c/oc (clone of https://x/oc at dev)')
  })
})

describe('references: operations', () => {
  it.live('saves a directory, attaches it to the calling thread, adds it to that thread’s instructions only, and survives a restart', () =>
    Effect.gen(function* () {
      const paths = yield* fixture
      const documentsFor = (thread: string) =>
        Effect.flatMap(makeKernel(plugins(paths.clones, paths.root)), kernel =>
          kernel.invoke(instructionsResolve, { cwd: paths.project }).pipe(withInvocation(inThread(thread))),
        ).pipe(Effect.map(resolved => resolved.documents.filter(document => document.path.startsWith('notrecode:references/'))))

      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel(plugins(paths.clones, paths.root))
        const saved = yield* kernel.invoke(referencesSave, { name: 'docs', source: paths.docs, description: 'project docs' })
        assert.deepInclude(saved, { name: 'docs', kind: 'directory', path: paths.docs, ref: null })
        const attached = yield* kernel.invoke(referencesAttach, { name: 'docs' }).pipe(withInvocation(inThread('t1')))
        assert.deepStrictEqual(attached, { threadId: 't1', attached: ['docs'] })
        // Attaching twice keeps one row.
        yield* kernel.invoke(referencesAttach, { name: 'docs', threadId: 't1' })
        assert.deepStrictEqual((yield* kernel.invoke(referencesList, {}).pipe(withInvocation(inThread('t1')))).attached, ['docs'])
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: paths.database })))

      // A new kernel on the same file: the thread's instructions carry the reference, another thread's do not.
      yield* Effect.gen(function* () {
        const [document] = yield* documentsFor('t1')
        assert.isDefined(document)
        assert.include(document?.content ?? '', `- docs: ${paths.docs} — project docs`)
        assert.deepStrictEqual(yield* documentsFor('t2'), [])

        const kernel = yield* makeKernel(plugins(paths.clones, paths.root))
        assert.deepStrictEqual(yield* kernel.invoke(referencesDetach, { name: 'docs', threadId: 't1' }), { threadId: 't1', attached: [] })
        assert.deepStrictEqual(yield* documentsFor('t1'), [])
        yield* kernel.invoke(referencesAttach, { name: 'docs', threadId: 't3' })
        assert.deepStrictEqual(yield* kernel.invoke(referencesRemove, { name: 'docs', confirm: true }), { removed: true })
        assert.deepStrictEqual((yield* kernel.invoke(referencesList, { threadId: 't3' })).attached, [], 'removing detaches everywhere')
        const fs = yield* FileSystem.FileSystem
        assert.isTrue(yield* fs.exists(paths.docs), 'a directory reference is never deleted')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: paths.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('refuses bad sources, unknown names and calls with no thread, each with a recovery hint', () =>
    Effect.gen(function* () {
      const paths = yield* fixture
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel(plugins(paths.clones, paths.root))
        const relative = yield* Effect.flip(kernel.invoke(referencesSave, { name: 'x', source: 'docs' }))
        assert.strictEqual(relative._tag, 'InvalidReferenceSource')
        const refOnDirectory = yield* Effect.flip(kernel.invoke(referencesSave, { name: 'x', source: paths.docs, ref: 'main' }))
        assert.strictEqual(refOnDirectory._tag, 'InvalidReferenceSource')
        const missing = yield* Effect.flip(kernel.invoke(referencesSave, { name: 'x', source: `${paths.root}/nope` }))
        assert.strictEqual(missing._tag, 'NotADirectory')
        const unknown = yield* Effect.flip(kernel.invoke(referencesAttach, { name: 'nope', threadId: 't1' }))
        assert.strictEqual(unknown._tag, 'UnknownReference')
        yield* kernel.invoke(referencesSave, { name: 'docs', source: paths.docs })
        const noThread = yield* Effect.flip(kernel.invoke(referencesAttach, { name: 'docs' }))
        assert.strictEqual(noThread._tag, 'NoThread')
        for (const error of [relative, refOnDirectory, missing, unknown, noThread])
          assert.isAbove('hint' in error && typeof error.hint === 'string' ? error.hint.length : 0, 10, error._tag)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: paths.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Spawns git (init, commit, clone): a few hundred ms on a loaded machine.
  it.live.skipIf(!hasGit)(
    'shallow-clones a git reference into the clones folder and deletes the clone on remove',
    () =>
      Effect.gen(function* () {
        const paths = yield* fixture
        const fs = yield* FileSystem.FileSystem
        yield* makeRepository(paths.docs, '# docs\n')
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([referencesPlugin({ clonesDirectory: paths.clones, home: paths.root, git })])
          const saved = yield* kernel.invoke(referencesSave, { name: 'upstream', source: `file://${paths.docs}`, ref: 'main' })
          assert.deepInclude(saved, { kind: 'git', ref: 'main', path: `${paths.clones}/upstream` })
          assert.strictEqual(yield* fs.readFileString(`${paths.clones}/upstream/README.md`), '# docs\n')
          const failed = yield* Effect.flip(kernel.invoke(referencesSave, { name: 'bad', source: `file://${paths.docs}`, ref: 'no-such-branch' }))
          assert.strictEqual(failed._tag, 'CloneFailed')
          assert.deepStrictEqual(yield* kernel.invoke(referencesRemove, { name: 'upstream', confirm: true }), { removed: true })
          assert.isFalse(yield* fs.exists(`${paths.clones}/upstream`))
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: paths.database })))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    15_000,
  )

  // Spawns git (init, two commits, four clones): a few seconds on a loaded machine.
  it.live.skipIf(!hasGit)(
    'leaves the previous clone usable when a replacement fails, then replaces it and cleans up the staging directory',
    () =>
      Effect.gen(function* () {
        const paths = yield* fixture
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* makeRepository(paths.docs, '# docs\n')
        const clone = `${paths.clones}/upstream`
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([referencesPlugin({ clonesDirectory: paths.clones, home: paths.root, git })])
          yield* kernel.invoke(referencesSave, { name: 'upstream', source: `file://${paths.docs}`, ref: 'main' })
          yield* kernel.invoke(referencesAttach, { name: 'upstream', threadId: 't1' })
          // A second commit, so a replacement that goes through is visible in the checkout's bytes.
          yield* fs.writeFileString(path.join(paths.docs, 'README.md'), '# docs v2\n')
          yield* gitRun(paths.docs, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-am', 'v2')
          // A first clone that fails leaves no name and no staging directory behind.
          const never = yield* Effect.flip(kernel.invoke(referencesSave, { name: 'gone', source: `file://${paths.docs}`, ref: 'no-such-branch' }))
          assert.strictEqual(never._tag, 'CloneFailed')
          assert.deepStrictEqual(yield* fs.readDirectory(paths.clones), ['upstream'])
          // Replacing it with a clone that fails keeps the old checkout, its record and its attachment.
          const failed = yield* Effect.flip(kernel.invoke(referencesSave, { name: 'upstream', source: `file://${paths.docs}`, ref: 'no-such-branch' }))
          assert.strictEqual(failed._tag, 'CloneFailed')
          assert.isTrue(yield* fs.exists(path.join(clone, 'README.md')), 'the earlier checkout is still there')
          assert.strictEqual(yield* fs.readFileString(path.join(clone, 'README.md')), '# docs\n', 'the earlier checkout is still readable')
          assert.isTrue(yield* fs.exists(path.join(clone, '.git')), 'the earlier checkout is still a git clone')
          const after = yield* kernel.invoke(referencesList, { threadId: 't1' })
          assert.deepInclude(after.references[0], { name: 'upstream', source: `file://${paths.docs}`, ref: 'main', path: clone })
          assert.deepStrictEqual(after.attached, ['upstream'], 'the failed replacement keeps the attachment')
          assert.deepStrictEqual(yield* fs.readDirectory(paths.clones), ['upstream'], 'no staging directory survives a failure')
          // A directory the user put in the clones folder is never moved or deleted either.
          yield* fs.makeDirectory(path.join(paths.clones, 'taken'), { recursive: true })
          yield* fs.writeFileString(path.join(paths.clones, 'taken', 'notes.md'), '# mine\n')
          const taken = yield* Effect.flip(kernel.invoke(referencesSave, { name: 'taken', source: `file://${paths.docs}`, ref: 'main' }))
          assert.strictEqual(taken._tag, 'CloneFailed')
          assert.strictEqual(yield* fs.readFileString(path.join(paths.clones, 'taken', 'notes.md')), '# mine\n')
          assert.deepStrictEqual(yield* fs.readDirectory(paths.clones).pipe(Effect.map(entries => entries.toSorted())), ['taken', 'upstream'])
          yield* fs.remove(path.join(paths.clones, 'taken'), { recursive: true, force: true })
          // The next valid save replaces the checkout and removes what it staged.
          yield* kernel.invoke(referencesSave, { name: 'upstream', source: `file://${paths.docs}`, ref: 'main' })
          assert.strictEqual(yield* fs.readFileString(path.join(clone, 'README.md')), '# docs v2\n', 'the replacement is in place')
          assert.deepStrictEqual(yield* fs.readDirectory(paths.clones), ['upstream'], 'no staging directory survives a success')
          assert.deepStrictEqual((yield* kernel.invoke(referencesList, { threadId: 't1' })).attached, ['upstream'])
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: paths.database })))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

  it('keeps every input JSON-Schema encodable, so agents and MCP get the operations as tools', () => {
    for (const operation of [referencesList, referencesSave, referencesRemove, referencesAttach, referencesDetach]) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isTrue(Schema.is(Schema.Record(Schema.String, Schema.Json))(document.schema), operation.id)
    }
  })
})
