import { Effect, Queue, Stream } from 'effect'
// The host is the one place that reads what the machine is: no Effect service lists its network interfaces or its
// physical memory.
// oxlint-disable-next-line no-restricted-imports -- listNetworkAddresses, totalMemory and hostname have no Effect equivalent; Bun and Node both expose node:os
import { hostname, networkInterfaces, totalmem } from 'node:os'
import { type HostAddress, type HostShape, type HostSignal, HostSignalFailed } from './contracts.ts'
import { ProcessControl } from './process-control.ts'

const { mailboxSignal, mailboxSignals, postSignal, spawnDetached, terminateWindowsTree } = ProcessControl

/**
 * The Node adapter, and the single place in NOTREcode source that touches `globalThis.process`: Effect has no service
 * that lists the environment, signals a foreign pid, measures memory, listens to signals or sets the exit code. It is read through
 * `globalThis` rather than a `node:*` import, so Bun runs it too, and every read tolerates a runtime without
 * `process` (workerd, the browser), where it reports an empty environment and no live pids.
 */
const current = (): NodeJS.Process | undefined => globalThis.process

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Every interface address Node reports, keeping the interface order; tolerates a runtime without `node:os` (throws there). */
const addresses = (): ReadonlyArray<HostAddress> => {
  try {
    return Object.values(networkInterfaces()).flatMap(entries =>
      (entries ?? []).flatMap(entry =>
        entry.family === 'IPv4' || entry.family === 'IPv6' ? [{ address: entry.address, family: entry.family, internal: entry.internal } as const] : [],
      ),
    )
  } catch {
    return []
  }
}

const windows = (): boolean => current()?.platform === 'win32'

/**
 * A pid this process may signal: a positive integer. 0 is this process's own group on macOS and Linux and this very
 * process on Windows (where signalling it terminates the caller), and a not-yet-known pid reads 0 (a ConPTY shell before
 * it connects): neither is ever a target.
 */
const signallable = (pid: number): boolean => Number.isInteger(pid) && pid > 0

const probe = (pid: number): boolean => {
  if (!signallable(Math.abs(pid))) return false
  try {
    current()?.kill(pid, 0)
    return current() !== undefined
  } catch {
    // ESRCH: gone. EPERM: owned by another user, or a zombie group on macOS; either way not signalable.
    return false
  }
}

/**
 * Posts a mailbox signal to a live pid only, as `process.kill` refuses a dead one (ESRCH): a letter to a dead pid would
 * wait for the next process that reuses that pid.
 */
const postLetter = (pid: number, signal: HostSignal): void => {
  if (!probe(pid)) throw new Error(`pid ${String(pid)} names no running process`)
  postSignal(pid, signal)
}

export const nodeHost: HostShape = {
  env: Effect.sync(() => ({ ...current()?.env })),
  get pid() {
    return current()?.pid ?? 0
  },
  get execPath() {
    return current()?.execPath ?? 'node'
  },
  get script() {
    return current()?.argv[1]
  },
  get platform() {
    return current()?.platform ?? 'unknown'
  },
  get arch() {
    return current()?.arch ?? 'unknown'
  },
  get nodeVersion() {
    return current()?.versions.node
  },
  memory: Effect.sync(() => {
    const usage = current()?.memoryUsage()
    return { rss: usage?.rss ?? 0, heapUsed: usage?.heapUsed ?? 0, external: usage?.external ?? 0 }
  }),
  totalMemory: Effect.sync(() => {
    try {
      return totalmem()
    } catch {
      return 0
    }
  }),
  networkAddresses: Effect.sync(addresses),
  hostname: Effect.sync(() => {
    try {
      return hostname() || undefined
    } catch {
      return undefined
    }
  }),
  isAlive: pid => Effect.sync(() => probe(pid)),
  // A negative pid addresses the group, which is what reaches the grandchildren of `pnpm dev`. Windows has no process
  // groups: the leader stands for its tree there.
  isGroupAlive: pid => Effect.sync(() => probe(windows() ? pid : -pid)),
  // Windows delivers no signal but termination: `SIGTERM`, `SIGINT` and `SIGKILL` all end the process at once there,
  // and the ones it cannot deliver at all go through the mailbox the receiving notrecode process watches.
  signal: input =>
    Effect.try({
      try: () => {
        if (!signallable(input.pid)) throw new Error(`pid ${String(input.pid)} names no process`)
        if (windows() && mailboxSignals.has(input.signal)) postLetter(input.pid, input.signal)
        else current()?.kill(input.pid, input.signal)
      },
      catch: error => new HostSignalFailed({ pid: input.pid, signal: input.signal, message: messageOf(error) }),
    }),
  signalGroup: input =>
    Effect.try({
      try: () => {
        if (!signallable(input.pid)) throw new Error(`pid ${String(input.pid)} names no process group`)
        if (!windows()) current()?.kill(-input.pid, input.signal)
        else if (mailboxSignals.has(input.signal)) postLetter(input.pid, input.signal)
        else terminateWindowsTree(input.pid)
      },
      catch: error => new HostSignalFailed({ pid: input.pid, signal: input.signal, message: messageOf(error) }),
    }),
  spawnDetached: input => spawnDetached(input, { windows: windows(), inherited: { ...current()?.env } }),
  onSignal: (signal: HostSignal) => {
    const native = Stream.callback<HostSignal>(queue =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const handler = () => Queue.offerUnsafe(queue, signal)
          current()?.on(signal, handler)
          return handler
        }),
        handler => Effect.sync(() => current()?.off(signal, handler)),
      ),
    )
    // On Windows a signal another process cannot deliver arrives through the mailbox, merged with any native delivery.
    return windows() && mailboxSignals.has(signal)
      ? Stream.merge(native, mailboxSignal(current()?.pid ?? 0, signal, { startedAt: Math.floor(globalThis.performance.timeOrigin) }))
      : native
  },
  setExitCode: code =>
    Effect.sync(() => {
      const host = current()
      if (host !== undefined) host.exitCode = code
    }),
}

/**
 * Drops process warnings that match, keeping Node's default printer for the rest. A CLI calls it once at its entry
 * point, for example to hide the ExperimentalWarning `node:sqlite` emits on every call.
 */
export const silenceWarnings = (matches: (warning: Error) => boolean): Effect.Effect<void> =>
  Effect.sync(() => {
    const host = current()
    const [defaultListener] = host?.listeners('warning') ?? []
    if (host === undefined || defaultListener === undefined) return
    host.off('warning', defaultListener)
    host.on('warning', warning => {
      if (!matches(warning)) defaultListener(warning)
    })
  })
