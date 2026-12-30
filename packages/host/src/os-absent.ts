import type { MachineReads as NodeReads } from './os-node.ts'

/**
 * `#os` in a Worker build, where workerd has no `node:os`: no interfaces, no memory or CPU counters, no load and no
 * process priorities. The Host adapter reads these answers as no addresses, unknown memory, unknown load and unknown
 * niceness, the same as it reads a runtime that refuses the call.
 */
export class MachineReads {
  static readonly networkInterfaces: typeof NodeReads.networkInterfaces = () => ({})
  static readonly totalmem: typeof NodeReads.totalmem = () => 0
  static readonly freemem: typeof NodeReads.freemem = () => 0
  static readonly cpus: typeof NodeReads.cpus = () => []
  static readonly loadavg: typeof NodeReads.loadavg = () => []
  static readonly getPriority: typeof NodeReads.getPriority = () => {
    throw new Error('a Worker has no process priorities')
  }
  static readonly hostname: typeof NodeReads.hostname = () => ''
}
