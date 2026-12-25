/**
 * What a terminal's shell runs in the foreground now, read from one `ps -A -o pid=,pgid=,tpgid=,tty=,comm=` table: the
 * processes of the terminal's foreground process group when that group is not the shell's own. A shell at its prompt
 * owns the foreground; `npm run dev` started from it takes it. Background jobs and prompt helpers (a `&` job, a
 * git-status daemon) live in other groups, so they never count, which a "has child processes" test would get wrong.
 */
interface Row {
  readonly pid: number
  readonly pgid: number
  readonly tpgid: number
  readonly tty: string
  readonly command: string
}

const rowOf = (line: string): Row | undefined => {
  const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.+?)\s*$/u.exec(line)
  if (match === null) return undefined
  const [, pid, pgid, tpgid, tty, command] = match
  if (pid === undefined || pgid === undefined || tpgid === undefined || tty === undefined || command === undefined) return undefined
  return { pid: Number(pid), pgid: Number(pgid), tpgid: Number(tpgid), tty, command: command.slice(command.lastIndexOf('/') + 1).replace(/^-/u, '') }
}

export interface Foreground {
  /** The command at the shell's own pid: after `exec tmux`, `ssh` or `python3`, it is no longer the shell. */
  readonly shell: string
  /** The commands that hold the foreground, once each; empty while the shell holds it itself. */
  readonly commands: ReadonlyArray<string>
  /** The shell's terminal under `/dev`: `ttys003` on macOS, `pts/3` on Linux. */
  readonly tty: string
}

/** `undefined`: the table does not say (the shell is not in it, or has no terminal), which is not "at its prompt". */
export const foregroundOf = (options: { readonly table: string; readonly shell: number }): Foreground | undefined => {
  const rows = options.table.split('\n').flatMap(line => rowOf(line) ?? [])
  const shell = rows.find(row => row.pid === options.shell)
  if (shell === undefined || shell.tpgid <= 0) return undefined
  if (shell.tpgid === shell.pgid) return { shell: shell.command, commands: [], tty: shell.tty }
  return {
    shell: shell.command,
    commands: [...new Set(rows.filter(row => row.pgid === shell.tpgid).map(row => row.command))],
    tty: shell.tty,
  }
}

/**
 * Whether a shell that holds the foreground is reading a command line, from its terminal's `stty -a`: a line editor (zsh,
 * bash, fish) takes keys one by one with canonical input and echo off, and turns them back on to run anything, its own
 * loops and rc files included. A shell's own one-key question (`read -q`, `read -n 1`) turns echo back on, and a silent
 * one (`read -s`) leaves echo off but sets `lnext` to `^V`; fish turns `iexten` off instead and may leave `^V`.
 * A shell without a line editor (dash) never says, so it never counts.
 */
export const readsKeys = (modes: string): boolean =>
  /(?:^|\s)-icanon\b/u.test(modes) && /(?:^|\s)-echo\b/u.test(modes) && (/(?:^|\s)-iexten\b/u.test(modes) || !/\blnext\s*=\s*\^V\b/u.test(modes))
