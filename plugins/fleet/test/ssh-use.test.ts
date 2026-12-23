import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SshUseNotes } from '@notrecode/host/ssh-use-notes'
import { Effect, FileSystem, Path } from 'effect'
import { SshUses } from '../src/ssh-use.ts'

const at = 1_796_490_000_000

describe('what a host did over ssh', () => {
  it('the newest of its test runs and landing gates counts, found by its id or its name', () => {
    const tests = [
      { host: 'tower', at: at - 5000 },
      { host: 'Linux tower', at },
      { host: 'other', at: at + 9000 },
    ]
    const gate = (time: string, lander: string | null) => ({ at: time, lander })
    const host = { id: 'tower', name: 'Linux tower' }
    assert.deepStrictEqual(SshUses.latest({ host, tests, gates: [gate('2020-01-01 10:00:00', 'tower')] }), { at, what: 'tests' })
    assert.deepStrictEqual(SshUses.latest({ host, tests, gates: [gate('2030-01-01 10:00:00', 'tower')] }), {
      at: Date.parse('2030-01-01T10:00:00'),
      what: 'landing',
    })
    assert.strictEqual(SshUses.latest({ host: { id: 'mini', name: '' }, tests, gates: [gate('no time', 'mini'), gate('2030-01-01 10:00:00', null)] }), null)
  })

  it.effect('a run leaves one note per host, the newest one, and none where no fleet ever was', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const stateDirectory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-ssh-use-' })
      yield* SshUseNotes.note({ stateDirectory, host: 'tower', at })
      assert.deepStrictEqual(yield* fs.readDirectory(stateDirectory), [])

      yield* fs.makeDirectory(path.join(stateDirectory, 'fleet'))
      yield* SshUseNotes.note({ stateDirectory, host: 'tower', at: at - 1 })
      yield* SshUseNotes.note({ stateDirectory, host: 'tower', at })
      yield* SshUseNotes.note({ stateDirectory, host: '../mac', at })
      yield* fs.writeFileString(path.join(stateDirectory, 'fleet', 'ssh-use', 'broken.json'), '{')
      const notes = [...(yield* SshUseNotes.notes(stateDirectory))].sort((left, right) => right.host.localeCompare(left.host))
      assert.deepStrictEqual(notes, [
        { host: 'tower', at },
        { host: '../mac', at },
      ])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
