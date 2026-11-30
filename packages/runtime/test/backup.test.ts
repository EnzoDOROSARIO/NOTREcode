import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { threadsCreate, threadsList } from '@maocode/threads/contracts'
import { Effect, Exit, FileSystem, Layer, Path, Schema } from 'effect'
import { BackupManifest, installationBackup, installationRestore, installationRestorePreview, local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { BackupArchive } from '../src/backup-archive.ts'
import { environment, platform, scratch } from './harness.ts'

const profile: ProfileOptions = { pluginLoad: 'off' }

/** One process lifetime on `home`, as an entry point runs it. */
const session = <A, E>(options: { readonly home: string; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(profile).pipe(Layer.provide(environment({ MAOCODE_HOME: options.home })))))

const titles = Effect.gen(function* () {
  const kernel = yield* Kernel
  return (yield* kernel.invoke(threadsList, {})).threads.map(thread => thread.title).sort()
})

/** A home with a thread, a secret reference, a lockfile, trust state and an installed plugin's files. */
const seeded = Effect.gen(function* () {
  const dirs = yield* scratch
  const path = yield* Path.Path
  yield* dirs.writeJson(dirs.installationFile, { secrets: { openai: 'MY_OPENAI_KEY' }, approvals: { mode: 'ask' } })
  yield* dirs.writeJson(path.join(dirs.home, 'plugins.lock.json'), { version: 1, plugins: {} })
  yield* dirs.writeJson(path.join(dirs.home, 'trust.json'), { projects: {} })
  yield* dirs.writeText(path.join(dirs.home, 'plugins', 'greeter', 'plugin.json'), '{"id":"greeter"}')
  yield* dirs.writeText(path.join(dirs.home, 'plugins', 'greeter', 'node_modules', 'dep', 'index.js'), 'export {}')
  yield* dirs.writeText(path.join(dirs.home, 'artifacts', 'blob.txt'), 'large attachment')
  yield* dirs.writeText(path.join(dirs.home, 'ai-accounts', 'profiles', 'claude', '.credentials.json'), '{"token":"never copied"}')
  return dirs
})

describe('installation backup and restore', () => {
  it.live(
    'restores a backup into a fresh home, where the next command sees the same threads and config',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* seeded
        const archive = path.join(dirs.home, '..', 'out', 'backup.tar.gz')
        const written = yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(threadsCreate, { title: 'kept across homes' })
            return yield* kernel.invoke(installationBackup, { out: archive })
          }),
        })
        assert.strictEqual(written.archive, archive)
        assert.isTrue(written.database.migrations > 0, 'the snapshot carries the migrations table')
        assert.isFalse(written.artifacts)
        assert.match(written.sha256, /^[0-9a-f]{64}$/)

        const opened = yield* BackupArchive.open(archive)
        const paths = [...opened.ranges.keys()]
        assert.deepStrictEqual(paths.slice(0, 2), ['manifest.json', 'database.sqlite'])
        assert.includeMembers(paths, ['home/config.json', 'home/plugins.lock.json', 'home/trust.json', 'home/plugins/greeter/plugin.json'])
        assert.isFalse(
          paths.some(each => each.includes('node_modules') || each.includes('ai-accounts') || each.startsWith('home/artifacts')),
          `dependencies, CLI logins and (by default) artifacts stay out: ${paths.join(', ')}`,
        )
        const manifestBytes = yield* opened.bytesOf('manifest.json')
        const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(BackupManifest))(new TextDecoder().decode(manifestBytes))
        assert.deepInclude(manifest, { format: 'maocode-backup', version: 1 })

        const fresh = path.join(dirs.home, '..', 'fresh')
        const preview = yield* session({
          home: dirs.home,
          use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationRestorePreview, { archive, home: fresh })),
        })
        assert.deepInclude(preview, { fresh: true, verified: true, applied: false, home: fresh })
        assert.deepStrictEqual(preview.database, {
          target: path.join(fresh, 'data', 'maocode.sqlite'),
          action: 'add',
          migrations: written.database.migrations,
          atRestart: false,
        })
        assert.isTrue(preview.files.every(file => file.action === 'add'))
        assert.isFalse(yield* fs.exists(fresh), 'a preview writes nothing')

        const restored = yield* session({
          home: dirs.home,
          use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationRestore, { archive, home: fresh, confirm: true })),
        })
        assert.isTrue(restored.applied)

        assert.deepStrictEqual(yield* session({ home: fresh, use: titles }), ['kept across homes'])
        const config = yield* fs.readFileString(path.join(fresh, 'config.json'))
        assert.include(config, 'MY_OPENAI_KEY', 'the secret reference (an env var name) is restored')
        assert.isFalse(yield* fs.exists(path.join(fresh, 'ai-accounts')))

        const again = yield* session({
          home: dirs.home,
          use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationRestorePreview, { archive, home: fresh })),
        })
        assert.deepInclude(again, { fresh: false })
        assert.isTrue(
          again.files.every(file => file.action === 'unchanged'),
          'a second restore changes no file',
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Several runtime boots on real SQLite files (backup, preview, restore, the restored home).
    10_000,
  )

  it.live(
    'artifacts are included on request',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const dirs = yield* seeded
        const archive = path.join(dirs.home, '..', 'with-artifacts.tar.gz')
        yield* session({ home: dirs.home, use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationBackup, { out: archive, artifacts: true })) })
        const paths = [...(yield* BackupArchive.open(archive)).ranges.keys()]
        assert.include(paths, 'home/artifacts/blob.txt')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Several runtime boots on real SQLite files (backup, preview, restore, the restored home).
    10_000,
  )

  it.live(
    'restoring over the open database stages it; the next start swaps it in',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* seeded
        const archive = path.join(dirs.home, '..', 'live.tar.gz')
        const plan = yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(threadsCreate, { title: 'before the backup' })
            yield* kernel.invoke(installationBackup, { out: archive })
            yield* kernel.invoke(threadsCreate, { title: 'after the backup' })
            return yield* kernel.invoke(installationRestore, { archive, confirm: true })
          }),
        })
        assert.deepInclude(plan.database, { action: 'change', atRestart: true })
        assert.isTrue(yield* fs.exists(`${plan.database.target}.restore`))
        assert.deepStrictEqual(yield* session({ home: dirs.home, use: titles }), ['before the backup'])
        assert.isFalse(yield* fs.exists(`${plan.database.target}.restore`))
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Several runtime boots on real SQLite files (backup, preview, restore, the restored home).
    10_000,
  )

  it.live(
    'a changed archive is refused before anything is written',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* seeded
        const archive = path.join(dirs.home, '..', 'original.tar.gz')
        const tampered = path.join(dirs.home, '..', 'tampered.tar.gz')
        yield* session({ home: dirs.home, use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationBackup, { out: archive })) })
        const opened = yield* BackupArchive.open(archive)
        const entries = yield* Effect.forEach([...opened.ranges.keys()], entryPath =>
          Effect.map(opened.bytesOf(entryPath), bytes => ({ path: entryPath, bytes })),
        )
        const edited = entries.map(entry => (entry.path === 'home/config.json' ? { ...entry, bytes: new TextEncoder().encode('{"secrets":{}}') } : entry))
        yield* BackupArchive.write({ target: tampered, entries: edited, mtime: 0 })
        const target = path.join(dirs.home, '..', 'never')
        const exit = yield* session({
          home: dirs.home,
          use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationRestore, { archive: tampered, home: target, confirm: true })),
        }).pipe(Effect.exit)
        assert.isTrue(Exit.isFailure(exit))
        assert.include(String(exit), 'checksums do not match for 1 entry: home/config.json')
        assert.isFalse(yield* fs.exists(target))
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Several runtime boots on real SQLite files (backup, preview, restore, the restored home).
    10_000,
  )
})
