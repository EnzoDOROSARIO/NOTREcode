// The host is the one place that reads what the machine is: no Effect service lists its network interfaces, its
// physical memory or its CPU counters. `#os` resolves here everywhere but in a Worker build (`workerd` condition of the
// package's `imports`), which takes `os-absent.ts` instead.
// oxlint-disable-next-line no-restricted-imports -- listNetworkAddresses, totalMemory, freeMemory, cpuTimes, loadAverage, niceness and hostname have no Effect equivalent; Bun and Node both expose node:os
import { cpus, freemem, getPriority, hostname, loadavg, networkInterfaces, totalmem } from 'node:os'

/** The machine's own reads, as Node and Bun answer them. */
export class MachineReads {
  static readonly networkInterfaces = networkInterfaces
  static readonly totalmem = totalmem
  static readonly freemem = freemem
  static readonly cpus = cpus
  static readonly loadavg = loadavg
  static readonly getPriority = getPriority
  static readonly hostname = hostname
}
