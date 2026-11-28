// oxlint-disable-next-line no-restricted-imports -- `comm` is a kernel file with no Effect service: naming a process is what a system monitor reads, and no runtime offers it.
import { writeFileSync } from 'node:fs'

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
 * `comm` itself, which makes a hash-named copy readable as `mao serve :7340` instead of `x7jyxja7c8gw24s`.
 *
 * Titles stay short (two or three words plus one identifier): the kernel keeps 15 bytes of `comm`, and macOS has only
 * the argv space that started the process.
 */
export const titleProcess = (title: string): void => {
  const host = globalThis.process
  if (host === undefined) return
  host.title = title
  if (host.platform !== 'linux') return
  try {
    // The kernel truncates to 15 bytes; a runtime without `/proc` (a sandbox, another OS behind a remote layer) keeps
    // the title above, which is what `args` shows.
    writeFileSync('/proc/self/comm', `${title}\n`)
  } catch {
    return
  }
}
