import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SweepRemote } from '../sweep-remote.ts'

/**
 * `sweep-remote.ts` is the host-side cleanup pass: orphaned worktree processes and scratch `notre serve` servers.
 * Pure rules are driven over recorded shapes; the dry CLI run proves the env/command wiring without killing anything.
 */

const home = '/Users/me'
const patterns = SweepRemote.scratchPatterns('/tmp/* /private/tmp/* *.tmp/* */tmp-ci/*')

describe('sweep-remote rules', () => {
  it('names a worktree from args first, else cwd, and never from a skipped command', () => {
    assert.strictEqual(SweepRemote.deriveWorktreeName(home, `node ${home}/fleet/wt/job-1/apps/web/dev.ts --port 0`, ''), 'job-1')
    assert.strictEqual(SweepRemote.deriveWorktreeName(home, 'node --import vite', `${home}/fleet/wt/job-12/apps/web`), 'job-12')
    assert.strictEqual(SweepRemote.worktreeNameFromCwd(home, `${home}/wt/job-2`), 'job-2')
    assert.strictEqual(SweepRemote.worktreeNameFromArgs(home, 'node /somewhere/else/app.ts'), null)
    assert.isTrue(SweepRemote.skipArgs('tmux attach'))
    assert.isTrue(SweepRemote.skipArgs('/usr/bin/git status'))
    assert.isTrue(SweepRemote.skipArgs('bash -c rm -rf worktree'))
    assert.isFalse(SweepRemote.skipArgs('node --import vite apps/web/dev.ts'))
  })

  it('sweeps only an old, logged, unclaimed, non-lander worktree process', () => {
    const observations = [
      { pid: 10, args: 'node app.ts', name: 'job-1', recent: false, logExists: true },
      { pid: 11, args: 'node app.ts', name: 'job-1', recent: true, logExists: true },
      { pid: 12, args: 'node app.ts', name: 'job-1', recent: false, logExists: false },
      { pid: 13, args: 'node app.ts', name: 'job-1', recent: false, logExists: true },
      { pid: 14, args: 'node app.ts', name: '_lander', recent: false, logExists: true },
      { pid: 15, args: 'git status', name: 'job-1', recent: false, logExists: true },
      { pid: 16, args: 'node app.ts', name: 'job-2', recent: false, logExists: true },
    ]
    assert.deepStrictEqual(SweepRemote.planWorktreeSweep({ selfPid: 13, liveSessions: ['job-2'], observations }), [10])
  })

  it('reads NOTRECODE_HOME from /proc and from ps eww, keeping absent homes unknown', () => {
    assert.strictEqual(SweepRemote.envHomeFromProc('PATH=/bin\0NOTRECODE_HOME=/tmp/x\0HOME=/h'), '/tmp/x')
    assert.strictEqual(SweepRemote.envHomeFromProc('PATH=/bin\0'), '')
    assert.strictEqual(SweepRemote.envHomeFromPs('notre serve :9000 NOTRECODE_HOME=/tmp/serve'), '/tmp/serve')
    assert.strictEqual(SweepRemote.envHomeFromPs('notre serve :9000'), '')
  })

  it('parses ps etimes and only the notre serve rows under a reaper', () => {
    assert.strictEqual(SweepRemote.etimeSeconds('10:00'), 600)
    assert.strictEqual(SweepRemote.etimeSeconds('01:00:00'), 3600)
    assert.strictEqual(SweepRemote.etimeSeconds('2-03:04:05'), 183845)
    const ps = [
      '  201     1    10:00 notre serve :9000',
      '  202     2 01:00:00 notre serve :9001',
      '  203     1 01:00:00 /usr/bin/node app.ts',
      '  204     1 01:00:00 notre serve :junk',
    ].join('\n')
    assert.deepStrictEqual(SweepRemote.scratchCandidates(ps, new Set([1])), [{ pid: 201, ppid: 1, etime: '10:00', port: ':9000' }])
  })

  it('keeps a port-guarded server and any non-scratch or unknown home, reaping only a scratch home', () => {
    assert.deepStrictEqual(SweepRemote.decideScratchServer({ port: ':7351', home: '/tmp/x', keepPorts: ['7351'], patterns }), {
      kind: 'KEEP',
      reason: 'port guard',
    })
    assert.deepStrictEqual(SweepRemote.decideScratchServer({ port: ':9000', home: '/tmp/x', keepPorts: ['7351'], patterns }), {
      kind: 'REAP',
      reason: 'home /tmp/x',
    })
    assert.deepStrictEqual(SweepRemote.decideScratchServer({ port: ':9000', home: '/Users/me/x', keepPorts: ['7351'], patterns }), {
      kind: 'KEEP',
      reason: 'home /Users/me/x',
    })
    assert.deepStrictEqual(SweepRemote.decideScratchServer({ port: ':9000', home: '', keepPorts: ['7351'], patterns }), {
      kind: 'KEEP',
      reason: 'home unknown',
    })
    assert.isTrue(SweepRemote.isScratchHome('/Users/me/work/a.tmp/server', patterns))
    assert.isTrue(SweepRemote.isScratchHome('/var/tmp-ci/run', patterns))
    assert.isFalse(SweepRemote.isScratchHome('/tmp', patterns))
  })
})

describe('sweep-remote dry run', () => {
  it.effect('prints the keep and reap decisions of the live process table without killing', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-sweep-remote-' })
      const homeDir = path.join(scratch, 'home')
      const bin = path.join(scratch, 'bin')
      yield* fs.makeDirectory(bin, { recursive: true })
      const writeBin = (name: string, content: string) =>
        Effect.gen(function* () {
          const file = path.join(bin, name)
          yield* fs.writeFileString(file, content)
          yield* fs.chmod(file, 0o755)
        })
      yield* writeBin('tmux', '#!/usr/bin/env bash\nexit 1\n')
      yield* writeBin('id', '#!/usr/bin/env bash\necho 501\n')
      yield* writeBin('pgrep', '#!/usr/bin/env bash\nexit 1\n')
      yield* writeBin(
        'ps',
        `#!/usr/bin/env bash
case "$*" in
  *"pid=,args="*) exit 0 ;;
  *"pid=,ppid=,etime=,command="*)
    echo "  200     1 01:30:00 notre serve :7351"
    echo "  201     1 01:30:00 notre serve :9000"
    exit 0 ;;
  *"eww"*)
    p=\${@: -1}
    if [ "$p" = 200 ]; then echo "notre serve :7351 NOTRECODE_HOME=/Users/me/live"; else echo "notre serve :9000 NOTRECODE_HOME=/tmp/scratch-server"; fi
    exit 0 ;;
esac
exit 1
`,
      )
      const script = path.join(root, 'tooling/fleet-lead/sweep-remote.ts')
      const basePath = process.env['PATH'] ?? ''
      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make(process.execPath, [script], {
              cwd: root,
              env: {
                HOME: homeDir,
                PATH: `${bin}:${basePath}`,
                SWEEP_DRY: '1',
                SWEEP_MIN: '0',
              },
              extendEnv: true,
              stdin: 'ignore',
            }),
          )
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
            { concurrency: 'unbounded' },
          )

          return { stdout, stderr, code: Number(exitCode) }
        }),
      )
      assert.strictEqual(result.code, 0, result.stderr)
      assert.deepStrictEqual(result.stdout.trim().split('\n'), ['KEEP pid 200 port :7351 port guard', 'REAP pid 201 port :9000 home /tmp/scratch-server'])
      assert.isFalse(yield* fs.exists(path.join(homeDir, 'fleet/logs/vibe-cleanup.log')))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
