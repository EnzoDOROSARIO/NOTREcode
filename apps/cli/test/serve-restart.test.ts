import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Ref, type Scope } from 'effect'
import { serveRestart } from '../src/commands/serve-restart.ts'

const { managedUnit, receiptLines, restartCommand, restartManagedService } = serveRestart

/**
 * An update must not leave the build it installed unserved: a machine that runs `mao serve` under a launchd agent or a
 * systemd user unit drains, then restarts that unit, and the receipt says so (VISION 34: "an updated machine's managed
 * service is not restarted"). No unit means the receipt names the command instead, never a silent success.
 *
 * The unit file is a fixture in a temp directory, so this runs on any machine and never touches a live service manager;
 * the drain and the external command are passed in, so the test sees the order (drain, then restart) as data.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** One machine's observations, in the order the step produced them: the drain and the command the service manager got. */
const recorded = () => Ref.make<ReadonlyArray<string>>([])

const home = { platform: 'linux', userHome: '/home/alice', xdgConfigHome: undefined }

describe('serve restart after an update', () => {
  it('names the unit the service manager reads, or nothing where maocode ships no unit', () => {
    assert.deepStrictEqual(managedUnit(home), {
      flavor: 'systemd',
      label: 'maocode-serve.service',
      file: '/home/alice/.config/systemd/user/maocode-serve.service',
    })
    assert.deepStrictEqual(
      managedUnit({ platform: 'linux', userHome: '/home/alice', xdgConfigHome: '/srv/xdg' })?.file,
      '/srv/xdg/systemd/user/maocode-serve.service',
    )
    assert.deepStrictEqual(managedUnit({ platform: 'darwin', userHome: '/Users/alice', xdgConfigHome: undefined }), {
      flavor: 'launchd',
      label: 'com.maocode.serve',
      file: '/Users/alice/Library/LaunchAgents/com.maocode.serve.plist',
    })
    assert.isNull(managedUnit({ platform: 'win32', userHome: 'C:\\Users\\alice', xdgConfigHome: undefined }), 'no unit ships for it, so nothing is claimed')
  })

  it('restarts the unit through its own service manager', () => {
    assert.deepStrictEqual(restartCommand({ flavor: 'systemd', uid: '1000' }), ['systemctl', '--user', 'restart', 'maocode-serve.service'])
    assert.deepStrictEqual(restartCommand({ flavor: 'launchd', uid: '501' }), ['launchctl', 'kickstart', '-k', 'gui/501/com.maocode.serve'])
  })

  live('drains, then restarts the unit, and the receipt says so', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-serve-restart-' })
      const file = path.join(root, 'maocode-serve.service')
      yield* fs.writeFileString(file, '[Unit]\nDescription=maocode server\n')
      const order = yield* recorded()
      const receipt = yield* restartManagedService({
        ...home,
        file,
        uid: '1000',
        drain: Ref.update(order, seen => [...seen, 'drain']),
        run: argv => Ref.updateAndGet(order, seen => [...seen, `run:${argv.join(' ')}`]).pipe(Effect.as({ code: 0, output: '' })),
      })
      assert.deepStrictEqual(
        yield* Ref.get(order),
        ['drain', 'run:systemctl --user restart maocode-serve.service'],
        'fleet work drains before the service manager stops the server',
      )
      assert.strictEqual(receipt._tag, 'Restarted')
      if (receipt._tag !== 'Restarted') return
      assert.strictEqual(receipt.command, 'systemctl --user restart maocode-serve.service')
      assert.strictEqual(receipt.unit.file, file)
      const lines = receiptLines(receipt)
      assert.include(lines[0], 'restarted maocode-serve.service (systemd --user) after draining')
      assert.include(lines[1], 'systemctl --user restart maocode-serve.service')
    }),
  )

  live('a machine with no unit gets the command that installs one, and nothing restarts', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-serve-restart-' })
      const order = yield* recorded()
      const receipt = yield* restartManagedService({
        ...home,
        file: path.join(root, 'maocode-serve.service'),
        uid: '1000',
        drain: Ref.update(order, seen => [...seen, 'drain']),
        run: argv => Ref.updateAndGet(order, seen => [...seen, `run:${argv.join(' ')}`]).pipe(Effect.as({ code: 0, output: '' })),
      })
      assert.strictEqual(receipt._tag, 'NotRestarted')
      assert.deepStrictEqual(yield* Ref.get(order), [], `nothing to drain or restart without a unit: ${receipt._tag === 'NotRestarted' ? receipt.problem : ''}`)
      if (receipt._tag !== 'NotRestarted') return
      assert.strictEqual(receipt.unit, null)
      assert.include(receipt.problem, 'no systemd user unit at')
      assert.include(receipt.hint, 'mao serve install --now')
      const lines = receiptLines(receipt)
      assert.include(lines[0], 'not restarted')
      assert.include(lines[1], 'mao serve install --now')
    }),
  )

  live('a service manager that refuses is reported with the way out, not as a restart', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-serve-restart-' })
      const file = path.join(root, 'com.maocode.serve.plist')
      yield* fs.writeFileString(file, '<plist version="1.0"></plist>\n')
      const receipt = yield* restartManagedService({
        platform: 'darwin',
        userHome: '/Users/alice',
        xdgConfigHome: undefined,
        file,
        uid: '501',
        drain: Effect.void,
        run: () => Effect.succeed({ code: 3, output: 'Bootstrap failed: 5: Input/output error' }),
      })
      assert.strictEqual(receipt._tag, 'NotRestarted')
      if (receipt._tag !== 'NotRestarted') return
      assert.strictEqual(receipt.unit?.label, 'com.maocode.serve')
      assert.include(receipt.problem, '`launchctl kickstart -k gui/501/com.maocode.serve` answered 3')
      assert.include(receipt.problem, 'Bootstrap failed')
      assert.include(receipt.hint, 'launchctl print gui/$(id -u)/com.maocode.serve')
      assert.include(receiptLines(receipt)[0], 'not restarted')
    }),
  )
})
