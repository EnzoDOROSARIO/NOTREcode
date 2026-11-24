import { Effect, Queue, Stream } from 'effect'
import { type HostShape, type HostSignal, HostSignalFailed } from './contracts.ts'

/**
 * The Node adapter, and the single place in maocode source that touches `globalThis.process`: Effect has no service
 * that lists the environment, signals a foreign pid, measures memory, listens to signals or sets the exit code. It is read through
 * `globalThis` rather than a `node:*` import, so Bun runs it too, and every read tolerates a runtime without
 * `process` (workerd, the browser), where it reports an empty environment and no live pids.
 */
const current = (): NodeJS.Process | undefined => globalThis.process

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const probe = (pid: number): boolean => {
  try {
    current()?.kill(pid, 0)
    return current() !== undefined
  } catch {
    // ESRCH: gone. EPERM: owned by another user, or a zombie group on macOS; either way not signalable.
    return false
  }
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
  isAlive: pid => Effect.sync(() => probe(pid)),
  // A negative pid addresses the group, which is what reaches the grandchildren of `pnpm dev`.
  isGroupAlive: pid => Effect.sync(() => probe(-pid)),
  signalGroup: input =>
    Effect.try({
      try: () => {
        current()?.kill(-input.pid, input.signal)
      },
      catch: error => new HostSignalFailed({ pid: input.pid, signal: input.signal, message: messageOf(error) }),
    }),
  onSignal: (signal: HostSignal) =>
    Stream.callback<HostSignal>(queue =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const handler = () => Queue.offerUnsafe(queue, signal)
          current()?.on(signal, handler)
          return handler
        }),
        handler => Effect.sync(() => current()?.off(signal, handler)),
      ),
    ),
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
