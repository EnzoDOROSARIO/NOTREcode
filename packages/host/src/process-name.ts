// oxlint-disable-next-line no-restricted-imports -- `comm` is a kernel file with no Effect service: naming a process is what a system monitor reads, and no runtime offers it.
import { writeFileSync } from 'node:fs'

/**
 * Whether an entry point of this process owns its name (`claimProcessName`). A module imported into somebody else's
 * process — a test runner that starts `notre tui` in-process, a daemon that hosts a command — must leave it alone.
 */
let claimed = false

/** Whether `titleProcess` named this process already: a deferred first name (`afterMs`) never overwrites it. */
let titled = false

/**
 * Takes ownership of this process's name, for the modules a runtime starts as an entry point: `apps/cli/src/main.ts`
 * (every `notre` command, `notre server run`, `notre __supervisor`), the supervisor's own `daemon.ts` entry, and the isolated
 * plugin child. A library module never claims: named from one, `titleProcess` leaves the process as the runtime named it.
 */
export const claimProcessName = (): void => {
  claimed = true
}

/**
 * How `ps -o comm=`, `top`, `htop` and a desktop system monitor name this process, and how `ps -o args=` shows its work.
 *
 * What each reads:
 *
 * 1. Linux `comm` is the main thread's name, 15 bytes (`TASK_COMM_LEN`), set with `prctl(PR_SET_NAME)` or by writing
 *    `/proc/self/comm`. Node names its main thread `MainThread`, and its `process.title` reaches `comm` only through the
 *    argv budget it overwrites (a title longer than the original argv is cut, and `comm` with it); Bun 1.4's setter never
 *    reaches the kernel, so a compiled binary keeps the file name it was executed as — a hash, for a copy under a
 *    generated name.
 * 2. Linux `cmdline` is the argv block, which Node's `process.title` overwrites in place.
 * 3. macOS `process.title` rewrites argv in place, and `ps` reads both of its fields from it: measured, a 31-byte argv
 *    cuts a longer title, and `ps -o args=` then shows the environment that follows it.
 *
 * So this writes both: the title through the runtime (command line everywhere, plus `p_comm` on macOS) and, on Linux,
 * `comm` itself, which makes a hash-named copy readable as `notre serve :7340` instead of `x7jyxja7c8gw24s`.
 *
 * Titles stay short (two or three words plus one identifier): the kernel keeps 15 bytes of `comm`, and macOS has only
 * the argv space that started the process.
 *
 * Only a claimed process is renamed (`claimProcessName`): a test runner that imports `notre tui` and starts it in-process,
 * or a daemon hosting a command, keeps the name it already has.
 *
 * `afterMs` names the process once it has run that long, unless something titled it first: on macOS the setter costs
 * about 10 ms (libuv loads the frameworks that rename a process: 9.8-10.2 ms on an Apple M4 against 0.1 ms on Linux,
 * 2026-12-06), which a one-shot `notre threads list` paid on every run for a name nobody sees. A command still running
 * after the delay is named as before, one that names itself sooner (`notre serve <url>`, the daemon, the TUI) keeps its
 * own name, and the timer never keeps the process alive.
 */
export const titleProcess = (title: string, options: { readonly afterMs?: number } = {}): void => {
  if (!claimed) return
  if (options.afterMs !== undefined) {
    const timer = setTimeout(() => {
      if (!titled) titleProcess(title)
    }, options.afterMs)
    timer.unref()
    return
  }
  const host = globalThis.process
  if (host === undefined) return
  titled = true
  host.title = title
  if (host.platform !== 'linux') return
  try {
    // The kernel truncates to 15 bytes; a runtime without `/proc` (a sandbox, another OS behind a remote layer) keeps
    // the title above, which is what `args` shows. No trailing newline: the kernel keeps it, so a title under 15 bytes
    // read back as `notre threads?` in `ps`.
    writeFileSync('/proc/self/comm', title)
  } catch {
    return
  }
}
