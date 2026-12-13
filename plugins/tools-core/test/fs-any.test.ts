import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { fsBrowseRoots, fsOpen, FsPathRefused } from '../src/contracts.ts'
import { alice, workspace } from './harness.ts'

/**
 * Open any file on the machine (owner, 2026-12-11): `fs.open` reaches a path outside the thread's workspace by absolute
 * or `~` path, listing a folder or reading a file, while the tools' guard keeps .env files and the hidden folders at the
 * top of home closed, and only the installation's owner may call it at all.
 */
describe('fs.open', () => {
  it.live('opens a text file outside the workspace by its absolute path, read-only', () =>
    Effect.gen(function* () {
      const { kernel, fs, path } = yield* workspace({})
      const elsewhere = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-any-' })
      const note = path.join(elsewhere, 'checklist.md')
      yield* fs.writeFileString(note, '# Today\n\n- open any file\n')
      const opened = yield* kernel.invoke(fsOpen, { path: note })
      assert.deepStrictEqual(
        { path: opened.path, kind: opened.kind, text: opened.text, insideWorkspace: opened.insideWorkspace },
        { path: note, kind: 'text', text: '# Today\n\n- open any file\n', insideWorkspace: false },
      )
      assert.strictEqual(opened.entries.length, 0)
    }),
  )

  it.live('lists a folder anywhere one level deep, folders first, with its parent and the file paths to open', () =>
    Effect.gen(function* () {
      const { kernel, fs, path } = yield* workspace({})
      const elsewhere = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-any-' })
      yield* fs.makeDirectory(path.join(elsewhere, 'src'), { recursive: true })
      yield* fs.writeFileString(path.join(elsewhere, 'b.md'), '')
      yield* fs.writeFileString(path.join(elsewhere, 'a.md'), '')
      const listed = yield* kernel.invoke(fsOpen, { path: elsewhere })
      assert.deepStrictEqual(
        listed.entries.map(entry => `${entry.kind}:${entry.name}`),
        ['directory:src', 'file:a.md', 'file:b.md'],
      )
      assert.deepStrictEqual(
        { kind: listed.kind, path: listed.path, home: listed.home !== '', parent: listed.parent },
        { kind: 'directory', path: elsewhere, home: true, parent: path.dirname(elsewhere) },
      )
      assert.strictEqual(listed.entries.at(-1)?.path, path.join(elsewhere, 'b.md'))
      assert.strictEqual(listed.entries.at(-1)?.closed, false)
    }),
  )

  it.live('expands ~ against the server’s home and opens it as a folder', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({})
      const home = yield* kernel.invoke(fsOpen, { path: '~' })
      assert.strictEqual(home.kind, 'directory')
      assert.strictEqual(home.path, home.home)
      const nested = yield* Effect.flip(kernel.invoke(fsOpen, { path: '~/definitely-not-here-7f3a' }))
      assert.strictEqual(nested._tag, 'FileNotFound')
    }),
  )

  it.live('keeps .env files and the hidden folders at the top of home closed, as the file tools do', () =>
    Effect.gen(function* () {
      const { kernel, fs, path } = yield* workspace({})
      const elsewhere = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-any-' })
      const dotenv = path.join(elsewhere, '.env.production')
      yield* fs.writeFileString(dotenv, 'TOKEN=hunter2\n')
      const refused = yield* Effect.flip(kernel.invoke(fsOpen, { path: dotenv }))
      assert.instanceOf(refused, FsPathRefused)
      assert.strictEqual(refused.reason, 'secret')
      const hidden = yield* Effect.flip(kernel.invoke(fsOpen, { path: '~/.ssh/id_rsa' }))
      assert.instanceOf(hidden, FsPathRefused)
      assert.strictEqual(hidden.reason, 'secret')
      // A dotfolder deeper down is ordinary project content, as the workspace tools allow it.
      const listed = yield* kernel.invoke(fsOpen, { path: elsewhere })
      assert.deepStrictEqual(
        listed.entries.filter(entry => entry.name === '.env.production').map(entry => entry.closed),
        [true],
      )
    }),
  )

  // A link is judged by where it leads: a symlink to a hidden home folder must not become a way around the guard, and
  // the pinned home makes the test own `~` without ever looking at the real one.
  it.live('follows a symbolic link to judge it by its real path, so a link cannot open a hidden folder', () =>
    Effect.gen(function* () {
      const { fs, path } = yield* workspace({})
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-home-' })
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-link-' })
      yield* fs.makeDirectory(path.join(home, '.ssh'), { recursive: true })
      yield* fs.writeFileString(path.join(home, '.ssh', 'id_rsa'), 'PRIVATE KEY\n')
      yield* fs.symlink(path.join(home, '.ssh'), path.join(outside, 'ssh'))
      const pinned = yield* workspace({ tools: { home } })
      const atHome = yield* pinned.kernel.invoke(fsOpen, { path: '~' })
      assert.strictEqual(atHome.path, home)
      const refused = yield* Effect.flip(pinned.kernel.invoke(fsOpen, { path: path.join(outside, 'ssh', 'id_rsa') }))
      assert.instanceOf(refused, FsPathRefused)
      assert.strictEqual(refused.reason, 'secret')
      // The same file through its own path, inside the pinned home's hidden folder, is closed too.
      const direct = yield* Effect.flip(pinned.kernel.invoke(fsOpen, { path: path.join(home, '.ssh', 'id_rsa') }))
      assert.instanceOf(direct, FsPathRefused)
      assert.strictEqual(direct.reason, 'secret')
    }),
  )

  // A home that is itself a link (/home → /var/home on Fedora Atomic, /Users on a moved volume): the hidden folders at
  // the top of where it really leads stay closed too, so a link elsewhere into them is refused.
  it.live('keeps the hidden folders closed when the home folder is itself a symbolic link', () =>
    Effect.gen(function* () {
      const { fs, path } = yield* workspace({})
      const realHome = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-real-home-' })
      const links = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-links-' })
      yield* fs.makeDirectory(path.join(realHome, '.ssh'), { recursive: true })
      yield* fs.writeFileString(path.join(realHome, '.ssh', 'id_rsa'), 'PRIVATE KEY\n')
      const home = path.join(links, 'home')
      yield* fs.symlink(realHome, home)
      yield* fs.symlink(path.join(home, '.ssh'), path.join(links, 'ssh'))
      const pinned = yield* workspace({ tools: { home } })
      const refused = yield* Effect.flip(pinned.kernel.invoke(fsOpen, { path: path.join(links, 'ssh', 'id_rsa') }))
      assert.instanceOf(refused, FsPathRefused)
      assert.strictEqual(refused.reason, 'secret')
    }),
  )

  it.live('refuses a caller that is not the installation’s owner, even in-process', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({})
      const denied = yield* Effect.flip(kernel.invoke(fsOpen, { path: '~' }).pipe(withInvocation(alice), Effect.provideService(CallerGrant, new Set())))
      assert.instanceOf(denied, FsPathRefused)
      assert.strictEqual(denied.reason, 'not-owner')
    }),
  )
})

describe('fs.browseRoots', () => {
  it.live('names the home folder and every mounted volume to browse from', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({})
      const roots = yield* kernel.invoke(fsBrowseRoots, {})
      assert.isTrue(roots.home.startsWith('/'))
      assert.isTrue(Array.isArray(roots.volumes))
      for (const volume of roots.volumes) {
        assert.isTrue(volume.path.startsWith('/'), volume.path)
        assert.isTrue(volume.name.length > 0)
      }
    }),
  )

  it.live('is refused to a caller that is not the owner', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({})
      const denied = yield* Effect.flip(kernel.invoke(fsBrowseRoots, {}).pipe(withInvocation(alice), Effect.provideService(CallerGrant, new Set())))
      assert.instanceOf(denied, FsPathRefused)
    }),
  )
})
