/**
 * The host adapter. Effect has no service that lists environment variables, signals a foreign pid or reports the
 * executable running this module, so those calls live here, once, over `globalThis.process` instead of a `node:*`
 * import. Nothing else in this package touches the host directly.
 */
export class Host {
  static readonly environment = (): Readonly<Record<string, string | undefined>> => globalThis.process.env ?? {}

  static readonly pid = (): number => globalThis.process.pid

  /** Nothing else in the package needs a path to the executable: the supervisor is spawned with this one. */
  static readonly executable = (): string => globalThis.process.execPath

  /** Reads `--name value` pairs from the host argv; the supervisor only takes `--home`. */
  static readonly arguments = () => {
    const argv = globalThis.process.argv.slice(2)
    const values: Record<string, string> = {}
    for (let index = 0; index < argv.length; index += 1) {
      const name = argv[index]
      const value = argv[index + 1]
      if (name === undefined || value === undefined || !name.startsWith('--')) continue
      values[name.slice(2)] = value
      index += 1
    }
    return values
  }

  /** `true` when the pid exists and this user may signal it. */
  static readonly isAlive = (pid: number): boolean => {
    try {
      globalThis.process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  /**
   * Signals an entire process group. Every supervisor-owned process is spawned detached, so its pid is its group id;
   * a negative pid addresses the group, which is what reaches the grandchildren of `pnpm dev`.
   */
  static readonly signalGroup = (pid: number, signal: 'SIGTERM' | 'SIGKILL'): void => {
    globalThis.process.kill(-pid, signal)
  }

  /** `true` when the whole group is gone. A zombie group on macOS refuses `0` with EPERM, which still means "not signalable". */
  static readonly isGroupAlive = (pid: number): boolean => {
    try {
      globalThis.process.kill(-pid, 0)
      return true
    } catch {
      return false
    }
  }

  /** The message of a thrown host call, without assuming its shape. */
  static readonly messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
}
