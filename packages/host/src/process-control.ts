// The process adapter for what Effect's spawner and Node's `process.kill` cannot do on every platform: a file as a
// detached child's stdio, a whole tree stopped on Windows, and the signals Windows has no way to deliver.
// oxlint-disable-next-line no-restricted-imports -- `spawn` with a file descriptor as stdio and `taskkill`: no Effect service passes a file to a child or stops a Windows process tree
import { execFileSync, spawn } from 'node:child_process'
// oxlint-disable-next-line no-restricted-imports -- the log descriptor a detached child writes to, and the signal mailbox: both are needed synchronously, inside a signal or a spawn
import { closeSync, mkdirSync, openSync, readdirSync, unlinkSync, watch, writeFileSync } from 'node:fs'
// oxlint-disable-next-line no-restricted-imports -- the per-user temporary directory that holds the signal mailbox
import { tmpdir } from 'node:os'
import { Effect, Queue, Schedule, Stream } from 'effect'
import { type DetachedSpawn, HostSpawnFailed, type HostSignal } from './contracts.ts'
import { WindowsEnvironment } from './windows-environment.ts'

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Opens the log for append and hands the descriptor to the child as its stdout and stderr, so the
 * child keeps writing after this process exits (`O_APPEND`, the same file a shell's `>>` would open). The pid is the
 * child's own, never a shell's. A spawn that fails (a missing program answers asynchronously, with no pid) fails here.
 */
const spawnDetached = (
  input: DetachedSpawn,
  host: { readonly windows: boolean; readonly inherited: Readonly<Record<string, string | undefined>> },
): Effect.Effect<number, HostSpawnFailed> =>
  Effect.callback<number, HostSpawnFailed>(resume => {
    let descriptor: number | undefined
    const fail = (error: unknown) => resume(Effect.fail(new HostSpawnFailed({ command: input.command, message: messageOf(error) })))
    try {
      descriptor = openSync(input.log, 'a', 0o600)
      const child = spawn(input.command, [...input.args], {
        cwd: input.cwd,
        // A Windows child needs SystemRoot and its kin whatever environment the caller chose (Node cannot open a socket
        // without it); elsewhere the environment is exactly the caller's.
        env: host.windows ? WindowsEnvironment.withEssentials(host.inherited, input.env) : input.env,
        detached: true,
        windowsHide: true,
        stdio: [input.stdin ?? 'ignore', input.stdout === 'ignore' ? 'ignore' : descriptor, descriptor],
      })
      const pid = child.pid
      if (pid === undefined) {
        child.once('error', fail)
        return
      }
      // A late error (the program exited at once) is the child's to log; this process has handed it over.
      child.on('error', () => {})
      child.unref()
      resume(Effect.succeed(pid))
    } catch (error) {
      fail(error)
    } finally {
      if (descriptor !== undefined) closeSync(descriptor)
    }
  })

/**
 * Stops `pid` and every process it started, on Windows, which has no process groups: `taskkill /T /F` walks the tree
 * from the parent links. Throws like `process.kill` does when the pid is gone, so a caller reads the same failure.
 */
const terminateWindowsTree = (pid: number): void => {
  execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
}

/**
 * The signals Windows cannot deliver to another process (`process.kill` answers ENOSYS), and that notrecode still uses
 * between its own processes: `SIGUSR2` asks a `notre serve` to hand its port over, `SIGHUP` asks a supervised process to
 * hang up. They travel through a per-user mailbox directory instead: one empty file per signal sent, named after the
 * pid and the signal, which the receiving process watches and removes (plans/work/windows-native.md W3).
 */
const mailboxSignals: ReadonlySet<HostSignal> = new Set<HostSignal>(['SIGUSR2', 'SIGHUP'])

const mailbox = (): string => `${tmpdir()}/notrecode-signals`

const prefixOf = (pid: number, signal: HostSignal) => `${String(pid)}.${signal}.`

/** Posts `signal` to `pid`'s mailbox; throws when the mailbox cannot be written, like a refused `process.kill`. */
const postSignal = (pid: number, signal: HostSignal): void => {
  const directory = mailbox()
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(`${directory}/${prefixOf(pid, signal)}${String(Date.now())}-${Math.random().toString(36).slice(2)}`, '', { mode: 0o600 })
}

/** How often the mailbox is read besides its watcher, which a network drive or an antivirus can keep silent. */
const mailboxPollMs = 1_000

/**
 * Emits once per `signal` posted to this process's mailbox, oldest first, while the stream runs. Each delivered file is
 * removed, so a signal is delivered once even when the watcher and the poll both see it.
 */
const mailboxSignal = (pid: number, signal: HostSignal): Stream.Stream<HostSignal> =>
  Stream.callback<HostSignal>(queue =>
    Effect.gen(function* () {
      const directory = mailbox()
      const prefix = prefixOf(pid, signal)
      const drain = () => {
        let names: ReadonlyArray<string>
        try {
          names = readdirSync(directory)
            .filter(name => name.startsWith(prefix))
            .sort()
        } catch {
          return
        }
        for (const name of names) {
          try {
            unlinkSync(`${directory}/${name}`)
          } catch {
            // Already taken by the other reader of this process: delivered once.
            continue
          }
          Queue.offerUnsafe(queue, signal)
        }
      }
      yield* Effect.sync(() => {
        try {
          mkdirSync(directory, { recursive: true, mode: 0o700 })
        } catch {
          // An unwritable temporary directory: no signal can arrive, and the poll below keeps trying.
        }
      })
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          try {
            const watcher = watch(directory, { persistent: false }, drain)
            watcher.on('error', () => {})
            return watcher
          } catch {
            return undefined
          }
        }),
        watcher => Effect.sync(() => watcher?.close()),
      )
      // A signal posted before this stream ran is still waiting; the poll covers a watcher that stays silent.
      yield* Effect.sync(drain).pipe(Effect.repeat(Schedule.spaced(mailboxPollMs)), Effect.forkScoped)
    }),
  )

/** The process adapter's pieces, which `nodeHost` wires into `Host`. */
export class ProcessControl {
  static readonly spawnDetached = spawnDetached
  static readonly terminateWindowsTree = terminateWindowsTree
  static readonly mailboxSignals = mailboxSignals
  static readonly postSignal = postSignal
  static readonly mailboxSignal = mailboxSignal
}
