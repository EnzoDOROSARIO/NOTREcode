/**
 * The machine's own counters, read from what both platforms print: `ps`, `vm_stat`, `sysctl`, `netstat` and `df` on
 * macOS, `/proc` and the same `ps` and `df` on Linux. Pure text in, numbers out, so a fixture proves each one and a
 * line this build cannot read is skipped instead of guessed.
 */

/** One process as `ps -axww -o pid=,ppid=,pcpu=,rss=,time=,stat=,args=` prints it. */
export interface PsRow {
  readonly pid: number
  readonly ppid: number
  /** What `ps` reports: a decaying average on macOS, the lifetime average on Linux; the sampler replaces it with a delta. */
  readonly cpuPercent: number
  /** Resident memory in bytes (`rss` is KiB); on macOS the sampler replaces it with the process's own memory (`topMemory`). */
  readonly memoryBytes: number
  /** CPU time used since it started. */
  readonly cpuTimeMs: number
  readonly command: string
}

export interface Traffic {
  readonly receivedBytes: number
  readonly sentBytes: number
}

interface Volume {
  readonly totalBytes: number
  readonly availableBytes: number
}

const kib = 1024

const finite = (value: number): number | undefined => (Number.isFinite(value) ? value : undefined)

/** `[[dd-]hh:]mm:ss[.cc]`, as `ps -o time=` prints it on macOS and Linux. */
const cpuTime = (text: string): number | undefined => {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/u.exec(text)
  if (match === null) return undefined
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match
  return finite(Math.round(((Number(days) * 24 + Number(hours)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000))
}

const psLine = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/u

const ps = (text: string): ReadonlyArray<PsRow> =>
  text.split('\n').flatMap(line => {
    const match = psLine.exec(line)
    if (match === null) return []
    const [, pid = '', ppid = '', cpu = '', rss = '', time = '', state = '', command = ''] = match
    // A zombie (Z) or, on macOS, a process exiting (E) has ended: it holds no memory and runs nothing, only a pid its
    // parent has not reaped yet, which `ps` prints as `(node)` or `<defunct>`.
    if (/^[ZE]/u.test(state)) return []
    const cpuTimeMs = cpuTime(time)
    if (cpuTimeMs === undefined) return []
    return [{ pid: Number(pid), ppid: Number(ppid), cpuPercent: Number(cpu), memoryBytes: Number(rss) * kib, cpuTimeMs, command: command.trim() }]
  })

const topLine = /^\s*(\d+)\s+(\d+)([BKMG])[+-]?\s*$/u
const topUnits = 'BKMG'

/**
 * `top -l 1 -stats pid,mem`: each process's own memory (its footprint, what Activity Monitor's Memory column shows).
 * `rss` counts the pages processes share once in each of them, so twenty `claude` add up to almost three times what they
 * take.
 */
const topMemory = (text: string): ReadonlyMap<number, number> | undefined => {
  const found = new Map(
    text.split('\n').flatMap(line => {
      const [, pid = '', size = '', unit = ''] = topLine.exec(line) ?? []
      const bytes = Number(size) * kib ** topUnits.indexOf(unit)
      return pid === '' ? [] : [[Number(pid), bytes] as const]
    }),
  )
  return found.size === 0 ? undefined : found
}

/**
 * What a person calls the process: a notrecode process keeps its whole title (`notre serve :7340`, `notre worker emi-1`),
 * every other one is its program's file name, as Activity Monitor and htop's short form show it.
 */
const programName = (command: string): string => {
  if (/^notre\s/u.test(command)) return command
  const program = command.split(/\s+/u)[0] ?? command
  return program.split('/').at(-1) ?? program
}

const vmStatPage = /page size of (\d+) bytes/u

/** `vm_stat`: memory in use as Activity Monitor's "Memory Used" counts it, app (active) + wired + compressed pages. */
const vmStatUsed = (text: string): number | undefined => {
  const pageSize = Number(vmStatPage.exec(text)?.[1] ?? Number.NaN)
  const pages = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)\\.?\\s*$`, 'mu').exec(text)?.[1] ?? Number.NaN)
  const used = (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * pageSize
  return finite(used)
}

const meminfoLine = (text: string, label: string): number => Number(new RegExp(`^${label}:\\s+(\\d+)\\s+kB\\s*$`, 'mu').exec(text)?.[1] ?? Number.NaN) * kib

/** `/proc/meminfo`: the total, and `MemAvailable`, what the kernel could hand out without reclaiming. */
const meminfo = (text: string): Volume | undefined => {
  const totalBytes = finite(meminfoLine(text, 'MemTotal'))
  const availableBytes = finite(meminfoLine(text, 'MemAvailable'))
  return totalBytes === undefined || availableBytes === undefined ? undefined : { totalBytes, availableBytes }
}

/** `sysctl -n vm.loadavg` (`{ 1.23 4.56 7.89 }`) or `/proc/loadavg` (`0.12 0.34 0.56 1/234 5678`). */
const loadavg = (text: string): readonly [number, number, number] | undefined => {
  const numbers = text.replaceAll(/[{}]/gu, ' ').trim().split(/\s+/u).slice(0, 3).map(Number)
  const [one, five, fifteen] = numbers
  if (numbers.length < 3 || one === undefined || five === undefined || fifteen === undefined || numbers.some(value => !Number.isFinite(value))) return undefined
  return [one, five, fifteen]
}

/** `/proc/stat`'s first line: every jiffy since boot, and those not idle or waiting on I/O. */
const procStat = (text: string): { readonly busy: number; readonly total: number } | undefined => {
  const line = /^cpu\s+(.+)$/mu.exec(text)?.[1]
  if (line === undefined) return undefined
  const fields = line.trim().split(/\s+/u).map(Number)
  if (fields.length < 5 || fields.some(value => !Number.isFinite(value))) return undefined
  const total = fields.reduce((sum, value) => sum + value, 0)
  const idle = (fields[3] ?? 0) + (fields[4] ?? 0)
  return { busy: total - idle, total }
}

const isLoopback = (name: string): boolean => name === 'lo' || name.startsWith('lo0')

/** Every interface but loopback, summed: a machine with loopback alone moved nothing, a text with no interface at all is not an answer. */
const beyondLoopback = (rows: ReadonlyArray<Traffic & { readonly name: string }>): Traffic | undefined =>
  rows.length === 0
    ? undefined
    : rows
        .filter(row => !isLoopback(row.name))
        .reduce((sum, row) => ({ receivedBytes: sum.receivedBytes + row.receivedBytes, sentBytes: sum.sentBytes + row.sentBytes }), {
          receivedBytes: 0,
          sentBytes: 0,
        })

/** `/proc/net/dev`: received and sent bytes summed over every interface but loopback. */
const netDev = (text: string): Traffic | undefined => {
  const rows = text.split('\n').flatMap(line => {
    const colon = line.indexOf(':')
    if (colon < 0) return []
    const name = line.slice(0, colon).trim()
    const fields = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/u)
      .map(Number)
    if (name === '' || name.includes('|') || fields.length < 9) return []
    return [{ name, receivedBytes: fields[0] ?? 0, sentBytes: fields[8] ?? 0 }]
  })
  return beyondLoopback(rows)
}

/**
 * `netstat -ibn` on macOS: one `<Link#n>` row per interface carries its byte counters (the address rows repeat them),
 * summed over every interface but loopback. The link row has no address for a tunnel, so the counters are read from the
 * end of the line, where `Ibytes … Obytes Coll` always sit.
 */
const netstat = (text: string): Traffic | undefined => {
  const rows = text.split('\n').flatMap(line => {
    const fields = line.trim().split(/\s+/u)
    const name = fields[0] ?? ''
    if (!(fields[2] ?? '').startsWith('<Link#')) return []
    const coll = fields.length - 1
    const receivedBytes = Number(fields[coll - 4])
    const sentBytes = Number(fields[coll - 1])
    if (!Number.isFinite(receivedBytes) || !Number.isFinite(sentBytes)) return []
    return [{ name, receivedBytes, sentBytes }]
  })
  return beyondLoopback(rows)
}

/** `df -P -k <path>`: the second line's size and available 1024-byte blocks. */
const df = (text: string): Volume | undefined => {
  const fields = (text.split('\n')[1] ?? '').trim().split(/\s+/u)
  const totalBytes = finite(Number(fields[1]) * kib)
  const availableBytes = finite(Number(fields[3]) * kib)
  return totalBytes === undefined || availableBytes === undefined ? undefined : { totalBytes, availableBytes }
}

export const HostParse = { ps, topMemory, cpuTime, programName, vmStatUsed, meminfo, loadavg, procStat, netDev, netstat, df }
