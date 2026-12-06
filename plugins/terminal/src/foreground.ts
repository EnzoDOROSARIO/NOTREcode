/**
 * What a terminal's shell runs in the foreground now, read from one `ps -A -o pid=,pgid=,tpgid=,comm=` table: the
 * processes of the terminal's foreground process group when that group is not the shell's own. A shell at its prompt
 * owns the foreground; `npm run dev` started from it takes it. Background jobs and prompt helpers (a `&` job, a
 * git-status daemon) live in other groups, so they never count, which a "has child processes" test would get wrong.
 */
interface Row {
  readonly pid: number
  readonly pgid: number
  readonly tpgid: number
  readonly command: string
}

const rowOf = (line: string): Row | undefined => {
  const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(.+?)\s*$/u.exec(line)
  if (match === null) return undefined
  const [, pid, pgid, tpgid, command] = match
  if (pid === undefined || pgid === undefined || tpgid === undefined || command === undefined) return undefined
  return { pid: Number(pid), pgid: Number(pgid), tpgid: Number(tpgid), command: command.slice(command.lastIndexOf('/') + 1).replace(/^-/u, '') }
}

export const foregroundCommands = (options: { readonly table: string; readonly shell: number }): ReadonlyArray<string> => {
  const rows = options.table.split('\n').flatMap(line => rowOf(line) ?? [])
  const shell = rows.find(row => row.pid === options.shell)
  if (shell === undefined || shell.tpgid <= 0 || shell.tpgid === shell.pgid) return []
  return [...new Set(rows.filter(row => row.pgid === shell.tpgid).map(row => row.command))]
}
