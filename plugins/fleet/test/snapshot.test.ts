import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { SnapshotFailed, takeSnapshot } from '../src/index.ts'
import { platformLayer } from './cluster.ts'

/** The snapshot's own claims, with no worker or socket involved. */
it.live('a snapshot skips ignored directories and refuses a blob whose file changed after it was taken', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-' })
    yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, 'node_modules', 'ignored'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, '.git'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'src', 'a.txt'), 'one\n')
    yield* fs.writeFileString(path.join(root, 'node_modules', 'ignored', 'index.js'), 'export {}')
    yield* fs.writeFileString(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')

    const snapshot = yield* takeSnapshot(root)
    assert.deepStrictEqual(
      snapshot.manifest.map(entry => entry.path),
      ['src/a.txt'],
    )
    assert.strictEqual(snapshot.bytes, 4)
    const hash = snapshot.manifest[0]?.hash
    assert.isDefined(hash)
    if (hash === undefined) return
    assert.strictEqual(new TextDecoder().decode(yield* snapshot.readBlob(hash)), 'one\n')
    const unknown = yield* Effect.flip(snapshot.readBlob('0000'))
    assert.strictEqual(unknown._tag, 'SnapshotFailed')
    assert.include(unknown.message, 'not part of this snapshot')

    yield* fs.writeFileString(path.join(root, 'src', 'a.txt'), 'two\n')
    const changed = yield* Effect.flip(snapshot.readBlob(hash))
    assert.isTrue(changed instanceof SnapshotFailed)
    assert.include(changed.message, 'changed after the snapshot')
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

/** Credentials and installation state never cross machines: the deny-list skips them wherever they appear. */
it.live('a snapshot skips databases, .env files, credentials and VCS internals', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-denied-' })
    for (const directory of ['src', 'data', '.jj', '.ssh']) yield* fs.makeDirectory(path.join(root, directory), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'notes.txt'), 'kept\n')
    yield* fs.writeFileString(path.join(root, 'src', 'app.mjs'), 'export const app = 1\n')
    for (const [file, content] of [
      ['notrecode.sqlite', 'identity seeds'],
      ['data/app.sqlite', 'rows'],
      ['data/app.sqlite-wal', 'wal'],
      ['app.db', 'rows'],
      ['.env', 'TOKEN=secret'],
      ['.env.local', 'TOKEN=secret'],
      ['id_rsa', '-----BEGIN PRIVATE KEY-----'],
      ['secret.pem', '-----BEGIN PRIVATE KEY-----'],
      ['service.key', 'key material'],
      ['.netrc', 'machine example.com login x password y'],
      ['data/.env.production', 'TOKEN=secret'],
      ['.git', 'gitdir: /elsewhere/.git/worktrees/thread'],
      ['.jj/repo', 'repo'],
      ['.ssh/id_ed25519', '-----BEGIN OPENSSH PRIVATE KEY-----'],
    ] as const)
      yield* fs.writeFileString(path.join(root, file), content)

    const snapshot = yield* takeSnapshot(root)
    assert.deepStrictEqual(
      snapshot.manifest.map(entry => entry.path),
      ['notes.txt', 'src/app.mjs'],
    )
    assert.strictEqual(snapshot.bytes, 'kept\n'.length + 'export const app = 1\n'.length)
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

it.live('a caller can narrow the snapshot to its VCS inventory without overriding safety exclusions', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-inventory-' })
    for (const directory of ['src', 'unlisted', 'node_modules']) yield* fs.makeDirectory(path.join(root, directory))
    for (const file of ['src/work-in-progress.ts', 'unlisted/generated.ts', 'node_modules/module.js', '.env.local'])
      yield* fs.writeFileString(path.join(root, file), 'not on the worker yet')
    const snapshot = yield* takeSnapshot(root, { files: ['src/work-in-progress.ts', 'node_modules/module.js', '.env.local', '../outside'] })
    assert.deepStrictEqual(
      snapshot.manifest.map(entry => entry.path),
      ['src/work-in-progress.ts'],
    )
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

/** A snapshot that would carry the installation home is refused, never quietly filtered. */
it.live('a snapshot refuses a root that is, is inside, or contains the NOTREcode home', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-home-' })
    const home = path.join(parent, 'home')
    const inside = path.join(home, 'workspace')
    const sibling = path.join(parent, 'project')
    for (const directory of [home, inside, sibling]) yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(home, 'config.json'), '{}')
    yield* fs.writeFileString(path.join(sibling, 'notes.txt'), 'kept\n')

    for (const root of [home, inside, parent]) {
      const refused = yield* Effect.flip(takeSnapshot(root, { notrecodeHome: home }))
      assert.strictEqual(refused._tag, 'SnapshotFailed')
      assert.include(refused.message, 'notrecode home')
      assert.include(refused.hint, 'workspace')
    }

    const allowed = yield* takeSnapshot(sibling, { notrecodeHome: home })
    assert.deepStrictEqual(
      allowed.manifest.map(entry => entry.path),
      ['notes.txt'],
    )
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)
