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

  it.effect('reads the load and the free memory of the machine it runs on, Linux or a Mac', () =>
    Effect.gen(function* () {
      const { stdout } = yield* Runner.capture({ command: '/bin/sh', args: ['-c', `echo ${HostCommands.load} ${HostCommands.memory}`] })
      assert.match(stdout, /^\d+\.\d+ \d+\n$/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect("counts a Mac host's free, inactive and speculative pages", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-commands-' })
      const pages = [
        'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
        'Pages free: 65536.',
        'Pages active: 999999.',
        'Pages inactive: 131072.',
        'Pages speculative: 65536.',
      ]
      yield* fs.writeFileString(path.join(bin, 'vm_stat'), `#!/bin/sh\ncat <<'END'\n${pages.join('\n')}\nEND\n`)
      yield* fs.chmod(path.join(bin, 'vm_stat'), 0o755)
      const script = `PATH=${bin}:$PATH; echo ${HostCommands.memory.replaceAll('/proc/meminfo', path.join(bin, 'no-meminfo'))}`
      assert.strictEqual((yield* Runner.capture({ command: '/bin/sh', args: ['-c', script] })).stdout, '4\n')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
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
