import type { Exposure } from '@maocode/mcp/contracts'
import { microvmProbe } from './contracts.ts'

/** Every channel: agent tool, MCP tool, `mao compute microvm probe` and a palette action. */
export const microvmExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: microvmProbe.id,
    render: {
      _tag: 'Table',
      columns: [
        { label: 'host', value: '{host}' },
        { label: 'via', value: '{transport}' },
        { label: 'reachable', value: '{reachable|map:true=yes,*=no}' },
        { label: 'os', value: '{os|default:-} {arch|default:}' },
        { label: 'kvm', value: '{kvm}' },
        { label: 'engine', value: '{engine|default:refuse}' },
        { label: 'isolation', value: '{isolation.kind|default:-}' },
        { label: 'fork', value: '{canFork|map:true=yes,*=no}' },
      ],
      empty: 'no microVM host is configured; add one under fleet.compute.microvm.hosts',
    },
  },
]
