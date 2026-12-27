import type { StatusRow, StatusRows } from '@notrecode/runtime-contracts/status-rows'
import { type Process } from './contracts.ts'
import { ProcessNames } from './names.ts'

const ownThread = 'none'

/** A name that holds a UUID or a long hex run (an id, not a word a person reads). */
const idLike = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,}/iu

/** The shell's name: the last path part of the command's first word (`/bin/zsh -l` gives `zsh`). */
const shellOf = (command: string): string => {
  const first = command.trim().split(/\s+/u)[0] ?? ''
  return first.split('/').at(-1) ?? ''
}

/** `localhost:5173`, or `localhost:5173, 5174` for several; a worker's name in place of localhost, alone when it has no port. */
const addressesOf = (process: Process): string => {
  const ports = Object.values(process.ports).toSorted((left, right) => left - right)
  const host = process.worker ?? 'localhost'
  if (ports.length === 0) return process.worker ?? ''
  return [`${host}:${ports[0] ?? ''}`, ...ports.slice(1).map(String)].join(', ')
}

const terminalName = (count: number, index: number): string => (count === 1 ? 'Terminal' : `Terminal ${String(index)}`)

/** The rows of one group: processes that are not terminals first, then terminals, each part newest first. */
const rowsOf = (processes: ReadonlyArray<Process>): ReadonlyArray<StatusRow> => {
  const terminals = processes.filter(process => process.terminal).toSorted((left, right) => left.startedAt - right.startedAt)
  const terminalTitles = new Map(terminals.map((process, index) => [process.name, terminalName(terminals.length, index + 1)] as const))
  const ordered = processes.toSorted((left, right) => Number(left.terminal) - Number(right.terminal) || right.startedAt - left.startedAt)

  return ordered.map((process): StatusRow => {
    const terminal = terminalTitles.get(process.name)
    const idTitle = idLike.test(process.name)
    const title = terminal ?? (idTitle ? process.command : process.name)
    const detail =
      terminal === undefined ? [addressesOf(process), ...(idTitle ? [] : [process.command])].filter(part => part !== '').join(' · ') : shellOf(process.command)
    return {
      id: process.name,
      title,
      detail,
      at: null,
      since: process.startedAt,
      state: 'running',
      model: '',
      account: '',
      depth: 0,
      parent: '',
      act: { name: process.name },
      command: { command: 'page.panel.open', input: { kind: 'processes', params: { process: process.name } } },
    }
  })
}

/** `processes.statusRows`: the running processes as the status bar's list, grouped by the thread that started them. */
export const processRows = (options: { readonly processes: ReadonlyArray<Process>; readonly titles: ReadonlyMap<string, string> }): StatusRows => {
  const running = options.processes.filter(process => process.status === 'running')
  const byThread = Map.groupBy(running, process => ProcessNames.threadOf(process) ?? ownThread)
  const threadIds = [...byThread.keys()].filter(id => id !== ownThread)
  const newestOf = (id: string): number => Math.max(...(byThread.get(id) ?? []).map(process => process.startedAt))
  const groups = threadIds
    .toSorted((left, right) => newestOf(right) - newestOf(left))
    .map(id => {
      const title = (options.titles.get(id) ?? '').trim() || 'Untitled thread'
      return {
        id,
        title,
        folded: false,
        rows: rowsOf(byThread.get(id) ?? []),
        command: { command: 'page.thread.open', input: { threadId: id, title } },
      }
    })
  const loose = byThread.get(ownThread)

  return {
    groups: loose === undefined ? groups : [...groups, { id: ownThread, title: 'Not in a thread', folded: false, rows: rowsOf(loose) }],
  }
}
