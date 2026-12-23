import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { HostCommands } from '../host-commands.ts'
import { Runner } from '../runner.ts'

/** The probe is run by a real shell over a PATH that holds some of the commands: what it prints is what a host answers. */
const answer = (input: { readonly present: ReadonlyArray<string>; readonly through: 'PATH' | 'path' }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-commands-' })
    for (const name of input.present) {
      yield* fs.writeFileString(path.join(bin, name), '#!/bin/sh\n')
      yield* fs.chmod(path.join(bin, name), 0o755)
    }
    const nowhere = path.join(bin, 'nowhere')
    const script = `PATH=${input.through === 'PATH' ? bin : nowhere}; ${HostCommands.probe(input.through === 'path' ? bin : '')}`

    return HostCommands.read((yield* Runner.capture({ command: '/bin/sh', args: ['-c', script] })).stdout)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the commands a host lacks', () => {
  it.effect('names each missing command, and none on a complete host', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* answer({ present: ['bun', 'git'], through: 'PATH' }), ['jq'])
      assert.deepStrictEqual(yield* answer({ present: HostCommands.names, through: 'PATH' }), [])
      assert.deepStrictEqual(yield* answer({ present: [], through: 'PATH' }), HostCommands.names)
    }),
  )

  it.effect("looks in the shards' own PATH too", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* answer({ present: ['jq', 'git'], through: 'path' }), ['bun'])
    }),
  )

  it('reads the answer wherever the other fields end, and no answer as unknown', () => {
    assert.deepStrictEqual(HostCommands.read('0.42 11 0 0 lacks=jq,\n'), ['jq'])
    assert.deepStrictEqual(HostCommands.read('0 0 lacks=\n'), [])
    assert.isUndefined(HostCommands.read('0.42 11 0 0\n'))
  })

  it('names only the hosts of the run, each once', () => {
    const missing = { m1: ['bun', 'git'], emi: ['jq'], cachyos: [] }
    assert.strictEqual(HostCommands.note({ missing, hosts: ['m1', 'cachyos', 'm1', 'emi'] }), '; missing commands: bun git on m1, jq on emi')
    assert.strictEqual(HostCommands.note({ missing, hosts: ['cachyos', 'new'] }), '')
  })
})
