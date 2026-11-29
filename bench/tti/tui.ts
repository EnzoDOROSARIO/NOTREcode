import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@maocode/host'
import { Console, Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

// Python supplies the PTY; the synchronized-update terminator is emitted after every complete paint.
const runner = String.raw`
import os, pty, select, signal, struct, sys, tempfile, termios, fcntl, time, json, statistics
entry, node = sys.argv[1:]
results = []
for i in range(5):
    with tempfile.TemporaryDirectory(prefix='mao-tti-') as root:
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
        settings = termios.tcgetattr(slave)
        settings[3] &= ~termios.ECHO
        termios.tcsetattr(slave, termios.TCSANOW, settings)
        start = time.monotonic()
        pid = os.fork()
        if pid == 0:
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
            for fd in (0, 1, 2): os.dup2(slave, fd)
            os.close(master)
            os.close(slave)
            os.chdir(root)
            path = os.environ.get('PATH', '/usr/bin:/bin')
            os.environ.clear()
            os.environ.update(PATH=path, HOME=root, MAOCODE_HOME=root, TERM='xterm-256color')
            os.execv(node, [node, entry, 'tui', '--color', 'none'])
        os.close(slave)
        output = b''
        first = None
        accepted = None
        try:
            os.write(master, b'ttiquartz')
            deadline = start + 60
            while accepted is None or first is None:
                remaining = deadline - time.monotonic()
                if remaining <= 0: raise RuntimeError('TUI readiness timed out: ' + repr(output[-1000:]))
                ready, _, _ = select.select([master], [], [], remaining)
                if not ready: continue
                data = os.read(master, 65536)
                if not data: raise RuntimeError('TUI exited before readiness')
                output += data
                now = (time.monotonic() - start) * 1000
                if first is None and b'\x1b[?2026l' in output:
                    first = now
                marker = output.find(b'ttiquartz')
                if marker >= 0 and b'\x1b[?2026l' in output[marker:]:
                    accepted = now
            results.append({'firstFrameMs': first, 'inputAcceptedMs': accepted})
        finally:
            try: os.killpg(pid, signal.SIGKILL)
            except ProcessLookupError: pass
            os.waitpid(pid, 0)
            os.close(master)
print(json.dumps({'samples': results, 'medianFirstFrameMs': statistics.median(x['firstFrameMs'] for x in results), 'medianInputAcceptedMs': statistics.median(x['inputAcceptedMs'] for x in results)}))
`

const program = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const entry = new URL('../../apps/cli/src/main.ts', import.meta.url).pathname
  const host = yield* Host
  const child = yield* spawner.spawn(ChildProcess.make('python3', ['-c', runner, entry, host.execPath]))
  yield* Effect.forkScoped(Stream.runForEach(child.stderr.pipe(Stream.decodeText()), text => Console.error(text)))
  const output = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString)
  const code = yield* child.exitCode
  if (code !== 0) return yield* Effect.fail(new Error(`PTY benchmark exited ${code}`))
  yield* Console.log(output)
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
