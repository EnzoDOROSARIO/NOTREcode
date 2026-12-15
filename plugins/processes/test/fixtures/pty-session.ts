import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect } from 'effect'
import { spawnPty } from '../../src/supervisor/pty.ts'

/**
 * One terminal session through the supervisor's pty adapter, in whatever runtime runs this file (`node` or `bun`): the
 * shell prints its size, waits for a line, prints what it read and its size again, and exits 7. The keys and the resize
 * are sent only once the first size arrived, so they prove input and a resize after spawn reach the child. Prints one
 * JSON line `{ runtime, output, exitCode, pid }`.
 *
 * On Windows the shell is Git Bash under ConPTY, where `stty` and `[ -t 0 ]` do not see the console (MSYS reads its own
 * terminals only): the same steps run in a Node child, which reads the pseudo-console natively. Node reads the console
 * size only when it next polls it, so the size after the resize is not part of the Windows report.
 */
const windows = globalThis.process.platform === 'win32'
const nodeSteps = [
  'const o = process.stdout',
  "const size = () => o.rows + ' ' + o.columns",
  'console.log(size())',
  "process.stdin.setEncoding('utf8')",
  "process.stdin.once('data', line => {",
  "  console.log('got:' + line.trim())",
  "  if (process.stdin.isTTY && o.isTTY) console.log('both-tty')",
  '  process.exit(7)',
  '})',
].join('; ')
const script = windows
  ? `node -e "${nodeSteps.replaceAll('"', '\\"')}"`
  : 'stty size; read line; echo "got:$line"; stty size; [ -t 0 ] && [ -t 1 ] && echo both-tty; exit 7'

const session = Effect.gen(function* () {
  const inherited = Object.entries(globalThis.process.env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const]))
  const env = windows ? Object.fromEntries(inherited) : { PATH: '/usr/bin:/bin' }
  const pty = yield* spawnPty({ command: script, cwd: windows ? globalThis.process.cwd() : '/', env, cols: 91, rows: 33 })
  let output = ''
  let answered = false
  const exitCode = yield* Effect.callback<number>(resume => {
    pty.onData(data => {
      output += data
      if (answered || !output.includes('33 91')) return
      answered = true
      pty.resize({ cols: 100, rows: 40 })
      pty.write('hello\r')
    })
    pty.onExit(exit => resume(Effect.succeed(exit.exitCode)))
  })
  // ConPTY's agent outlives the shell until the pseudo-console is closed, as the supervisor's session scope does.
  if (windows) pty.hangUp()
  yield* Console.log(JSON.stringify({ runtime: 'Bun' in globalThis ? 'bun' : 'node', output, exitCode, pid: pty.pid }))
})

Effect.runPromise(Effect.scoped(session).pipe(Effect.provide(NodeServices.layer))).catch(error => Effect.runPromise(Console.error(String(error))))
