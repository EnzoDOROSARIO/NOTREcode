import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { serveUnit, type ServiceCommand } from '../src/commands/serve-install.ts'
import { runCliIn, scratch } from './harness.ts'

/**
 * `mao serve install` writes the no-root VPS path: a systemd **user** unit (a launchd agent on macOS) that runs this
 * binary's `serve` on the installation's host/port. The VPS trial hand-wrote that unit and found two defects only the
 * unit can carry: systemd's default `KillMode=control-group` kills the detached process supervisor on restart (F2), and a
 * unit without linger stops at logout and never starts at boot (F10). `SuccessExitStatus=130` was the workaround for F4
 * and must not come back: `mao serve` now exits 0 on a signal.
 *
 * The unit text is asserted from a temp directory, so this runs on any machine. The real `systemctl --user` steps only
 * run with `MAOCODE_SERVE_INSTALL_LIVE=1`, on Linux, and clean up after themselves.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const command: ServiceCommand = { executable: '/usr/bin/node', args: ['/opt/mao/mao.mjs', 'serve', '--host', '100.64.12.34', '--port', '7340'] }

const unit = () => serveUnit.systemdUnit({ command, home: '/home/alice/.maocode', host: '100.64.12.34', port: 7340 })

describe('mao serve install', () => {
  it('systemd: runs this binary on its address, survives a restart, and needs no SuccessExitStatus', () => {
    const text = unit()
    assert.include(text, 'ExecStart=/usr/bin/node /opt/mao/mao.mjs serve --host 100.64.12.34 --port 7340')
    assert.include(text, 'Environment=MAOCODE_HOME=/home/alice/.maocode')
    assert.include(text, 'Restart=on-failure')
    assert.include(text, 'KillMode=process')
    assert.include(text, 'WantedBy=default.target')
    assert.notInclude(text, 'SuccessExitStatus', 'mao serve exits 0 on SIGTERM/SIGINT, so the 130 workaround is gone')
    // A user unit, not a system one: no User=, no root-owned state.
    assert.notInclude(text, 'User=')
  })

  it('launchd: runs the same command, restarts on failure and starts at login', () => {
    const text = serveUnit.launchdAgent({ command, home: '/Users/alice/.maocode', host: '127.0.0.1', port: 7340 })
    assert.include(text, '<key>Label</key>')
    assert.include(text, '<string>com.maocode.serve</string>')
    assert.include(text, '<string>/opt/mao/mao.mjs</string>')
    assert.include(text, '<string>serve</string>')
    assert.include(text, '<string>--port</string>')
    assert.include(text, '<key>RunAtLoad</key>')
    assert.include(text, '<key>SuccessfulExit</key>')
    assert.notInclude(text, 'KillMode', 'that is a systemd-only setting')
  })

  it('quotes an argument that systemd would otherwise split', () => {
    const text = serveUnit.systemdUnit({
      command: { executable: '/opt/mao home/mao', args: ['serve', '--host', '127.0.0.1'] },
      home: '/home/alice/.maocode',
      host: '127.0.0.1',
      port: 7340,
    })
    assert.include(text, 'ExecStart="/opt/mao home/mao" serve --host 127.0.0.1')
  })

  it('units: writes where the service manager reads, never under MAOCODE_HOME', () => {
    // The installation home moves with MAOCODE_HOME; the service manager only reads the *OS user's* config directory. The
    // VPS trial wrote `$MAOCODE_HOME/.config/systemd/user` and `systemctl --user enable` answered "Unit does not exist".
    assert.strictEqual(serveUnit.unitsDirectory({ flavor: 'systemd', userHome: '/home/alice', xdgConfigHome: undefined }), '/home/alice/.config/systemd/user')
    assert.strictEqual(serveUnit.unitsDirectory({ flavor: 'systemd', userHome: '/home/alice', xdgConfigHome: '/srv/xdg' }), '/srv/xdg/systemd/user')
    assert.strictEqual(serveUnit.unitsDirectory({ flavor: 'launchd', userHome: '/Users/alice', xdgConfigHome: '/Users/alice/.config' }), '/Users/alice/Library/LaunchAgents')
  })

  live(
    'writes the unit to a directory and removes it, and --now is what touches the service manager',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const flavor = serveUnit.flavorOf(globalThis.process?.platform ?? 'unknown')
        assert.isTrue(flavor !== undefined, 'this platform has a service flavor')
        if (flavor === undefined) return
        const directory = path.join(dirs.root, 'units')
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        const written = yield* mao('serve', 'install', '--dir', directory, '--host', '100.64.12.34', '--port', '9000')
        assert.isTrue(written.success, written.output)
        assert.include(written.stdout, `wrote ${path.join(directory, serveUnit.fileNameOf(flavor))}`)
        // No service manager ran: `--dir` is the inspection path, and `--now` was not passed.
        assert.notInclude(written.stdout, 'enabled and started')
        assert.notInclude(written.stdout, 'loaded com.maocode.serve')
        const text = yield* fs.readFileString(path.join(directory, serveUnit.fileNameOf(flavor)))
        if (flavor === 'systemd') {
          assert.include(text, 'ExecStart=')
          assert.include(text, 'serve --host 100.64.12.34 --port 9000')
          assert.include(text, `Environment=MAOCODE_HOME=${dirs.home}`)
          assert.include(text, 'KillMode=process')
          assert.notInclude(text, 'SuccessExitStatus')
        } else {
          assert.include(text, '<key>ProgramArguments</key>')
          assert.include(text, '<string>100.64.12.34</string>')
          assert.include(text, `<string>${dirs.home}</string>`, 'the agent pins the installation home it was installed from')
        }
        // Linger is Linux-only knowledge and is always reported: on, off with the exact command, or not applicable.
        if (flavor === 'systemd') assert.match(written.stderr, /linger: (?:on|off)/u)
        else assert.include(written.stderr, 'linger: not applicable')

        const removed = yield* mao('serve', 'install', '--remove', '--dir', directory)
        assert.isTrue(removed.success, removed.output)
        assert.include(removed.stdout, `removed ${path.join(directory, serveUnit.fileNameOf(flavor))}`)
        assert.isFalse(yield* fs.exists(path.join(directory, serveUnit.fileNameOf(flavor))), 'the unit file is gone')
        // `--dir --remove` never reaches the supervisor: nothing it could stop belongs to this scratch home.
        assert.notInclude(removed.stdout, 'supervisor: stopped')
      }),
    // Three in-process `mao` boots, each loading the full CLI profile.
    60_000,
  )

  it.live.skipIf((globalThis.process?.env.MAOCODE_SERVE_INSTALL_LIVE ?? '') !== '1' || globalThis.process?.platform !== 'linux')(
    'the real systemctl --user path, behind MAOCODE_SERVE_INSTALL_LIVE=1',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const root = path.resolve(import.meta.dirname, '..', '..', '..')
        const mao = (...args: ReadonlyArray<string>) =>
          spawner.string(
            ChildProcess.make(globalThis.process.execPath, [path.join(import.meta.dirname, '..', 'src', 'main.ts'), ...args], {
              cwd: root,
              env: { HOME: dirs.home, MAOCODE_HOME: dirs.home, MAOCODE_OPEN: '0' },
              extendEnv: false,
              stdin: 'ignore',
              stdout: 'pipe',
              stderr: 'pipe',
            }),
          )
        const systemctl = (...args: ReadonlyArray<string>) => spawner.string(ChildProcess.make('systemctl', ['--user', ...args], { stdin: 'ignore' }))
        // Never leave a unit behind, even when the assertions below fail.
        yield* Effect.addFinalizer(() => mao('serve', 'install', '--remove').pipe(Effect.ignore))
        yield* mao('serve', 'install', '--now', '--port', '0')
        assert.strictEqual((yield* systemctl('is-enabled', 'maocode-serve.service')).trim(), 'enabled')
        yield* mao('serve', 'install', '--remove')
        assert.isFalse(yield* fs.exists(path.join(dirs.home, '.config', 'systemd', 'user', 'maocode-serve.service')))
        yield* Effect.ignore(systemctl('is-enabled', 'maocode-serve.service'))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    120_000,
  )
})

describe('linger', () => {
  it('names the exact root step', () => {
    assert.strictEqual(serveUnit.lingerCommand, 'sudo loginctl enable-linger $USER')
  })
})
