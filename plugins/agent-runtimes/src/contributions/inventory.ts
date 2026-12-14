import { contribute, type Contribution } from '@notrecode/kernel/contribution'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect } from 'effect'
import { harnessProcesses } from '@notrecode/agent-runtime-contracts/harness-processes'
import { harnessVersionTargets } from '@notrecode/agent-runtime-contracts/version-targets'
import type { ContributionDomain, RuntimeSources } from './sources.ts'

/** The inventories this runtime feeds: the CLI processes it runs on this machine, and the versions that CLI targets. */
const inventory = (sources: RuntimeSources): ReadonlyArray<Contribution | ReturnType<typeof whenLoaded>> => [
  whenLoaded(
    contribute(harnessProcesses).finalize({
      name: sources.definition.id,
      map: recorded => Effect.sync(() => [...recorded, ...sources.cliProcesses.values()]),
    }),
  ),
  whenLoaded(
    contribute(harnessVersionTargets).finalize({
      name: sources.definition.id,
      map: targets =>
        Effect.map(sources.currentCli, cli => {
          const target = { agent: sources.definition.id, protocol: sources.protocol.id, ...cli }

          return [...targets, sources.protocol.testedVersions === undefined ? target : { ...target, tested: sources.protocol.testedVersions }]
        }),
    }),
  ),
]

export const inventoryDomain: ContributionDomain = { file: 'inventory.ts', order: 2, build: inventory }
