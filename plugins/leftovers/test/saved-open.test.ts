import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Reveal } from '@notrecode/host/reveal'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { leftoversOpenSaved } from '../src/contracts.ts'
import { leftoversPlugin } from '../src/index.ts'
import { SavedFiles } from '../src/saved.ts'

/**
 * `leftovers.openSaved` starts a program on the owner's screen, so what it refuses is the claim: nobody but the person at
 * the machine, and nothing but a folder a save made. The window itself is not opened here; its command is checked instead.
 */

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-saved-open-' }))
  const home = path.join(dir, 'home')
  const rescued = path.join(home, 'leftovers', 'rescued')
  const saved = path.join(rescued, '2b0da434-1766600000000')
  yield* fs.makeDirectory(path.join(saved, '.tmp'), { recursive: true })
  const kernel = yield* makeKernel([leftoversPlugin({ home })])

  return { kernel, fs, path, dir, home, rescued, saved }
})

describe('leftovers.openSaved', () => {
  it.effect('opens only a folder a save made', () =>
    Effect.gen(function* () {
      const { fs, path, dir, home, rescued, saved } = yield* fixture
      const elsewhere = path.join(dir, 'elsewhere-1')
      yield* fs.makeDirectory(elsewhere)
      yield* fs.makeDirectory(path.join(rescued, 'notes'))
      yield* fs.writeFileString(path.join(rescued, 'file-1'), 'a file')
      yield* fs.symlink(elsewhere, path.join(rescued, 'link-1'))
      const made = (asked: string) => SavedFiles.madeBySave({ fs, path }, { home, asked }).pipe(Effect.orElseSucceed(() => false))

      assert.isTrue(yield* made(saved))
      for (const asked of [
        elsewhere,
        rescued,
        home,
        path.join(saved, '.tmp'),
        path.join(rescued, 'notes'),
        path.join(rescued, 'file-1'),
        path.join(rescued, 'link-1'),
        path.join(rescued, 'missing-1'),
        `${rescued}/../rescued/${path.basename(saved)}`,
        `${rescued}/x/../../../../elsewhere-1`,
      ])
        assert.isFalse(yield* made(asked), asked)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses an agent and a paired device, and says what to do instead', () =>
    Effect.gen(function* () {
      const { kernel, saved } = yield* fixture
      for (const participant of [
        { id: 'agent:claude', kind: 'agent' as const },
        { id: 'device:phone', kind: 'human' as const },
      ]) {
        const refusal = yield* kernel
          .invoke(leftoversOpenSaved, { path: saved })
          .pipe(withInvocation({ participant, scope: {}, correlationId: 'saved-open-test' }), Effect.flip)
        assert.include(String(refusal), participant.id)
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('opens a window on the folder itself, on each system', () => {
    const folder = '/home/leftovers/rescued/t1-1'
    assert.deepStrictEqual(Reveal.folderCommand({ platform: 'darwin', folder }), { command: '/usr/bin/open', args: [folder] })
    assert.deepStrictEqual(Reveal.folderCommand({ platform: 'win32', folder }), { command: 'C:\\Windows\\explorer.exe', args: [folder] })
    assert.deepStrictEqual(Reveal.folderCommand({ platform: 'linux', folder }), { command: '/usr/bin/xdg-open', args: [folder] })
  })
})
