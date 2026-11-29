import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const runner = String.raw`
import os, pty, select, signal, subprocess, sys, tempfile, time

entry = os.path.abspath(sys.argv[1])
runs = int(sys.argv[2])
if runs < 1:
    raise SystemExit('runs must be positive')
with tempfile.TemporaryDirectory(prefix='maocode-tti-') as scratch:
    for workload, args in [('mao', []), ('help', ['--help']), ('threads list', ['threads', 'list']), ('chat', ['chat']), ('repl', ['repl'])]:
        samples = []
        for index in range(runs):
            home = os.path.join(scratch, workload + str(index))
            os.mkdir(home)
            env = dict(PATH=os.environ.get('PATH', '/usr/bin:/bin'), HOME=home, MAOCODE_HOME=home, MAOCODE_PROJECT=home, MAOCODE_SHARED_SERVER='off', TERM='xterm-256color')
            master = slave = None
            child = None
            started = time.monotonic()
            try:
                if workload in ('mao', 'repl'):
                    master, slave = pty.openpty()
                    child = subprocess.Popen(['node', entry, *args], cwd=home, env=env, stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
                    os.close(slave)
                    slave = None
                    fd = master
                    marker = '› '.encode()
                else:
                    child = subprocess.Popen(['node', entry, *args], cwd=home, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
                    fd = child.stdout.fileno()
                    marker = None
                data = b''
                deadline = started + 60
                while True:
                    ready, _, _ = select.select([fd], [], [], max(0, deadline - time.monotonic()))
                    if not ready:
                        raise RuntimeError(workload + ' timed out before actionable output')
                    chunk = os.read(fd, 65536)
                    if not chunk:
                        print(workload + ': exited before stdout; no TTI sample', flush=True)
                        break
                    data += chunk
                    if (marker is None and data.strip()) or (marker is not None and marker in data):
                        samples.append((time.monotonic() - started) * 1000)
                        break
            finally:
                if child is not None:
                    if child.poll() is None:
                        try:
                            os.killpg(child.pid, signal.SIGKILL)
                        except (ProcessLookupError, PermissionError):
                            pass
                    child.wait()
                if slave is not None:
                    os.close(slave)
                if master is not None:
                    os.close(master)
        if samples:
            print(workload + ': ' + ', '.join(f'{value:.1f}' for value in samples) + ' ms; median ' + f'{sorted(samples)[len(samples)//2]:.1f} ms', flush=True)
`

const main = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  if (args.length > 2 || (args[1] !== undefined && !/^[1-9]\d*$/u.test(args[1]))) {
    return yield* Effect.fail(new Error('Usage: node bench/tti/cli.ts [entry] [runs=5]'))
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* spawner.spawn(
    ChildProcess.make('python3', ['-c', runner, args[0] ?? new URL('../../apps/cli/src/main.ts', import.meta.url).pathname, args[1] ?? '5'], {
      stdout: 'inherit',
      stderr: 'inherit',
    }),
  )
  const code = yield* child.exitCode
  if (code !== 0) return yield* Effect.fail(new Error(`CLI benchmark exited ${code}`))
})

NodeRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
