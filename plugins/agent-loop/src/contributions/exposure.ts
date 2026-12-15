import { contributeEach } from '@notrecode/kernel/contribution'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect } from 'effect'
import { agentLoopExposures, catalogEntries as catalogRows } from '../exposures.ts'
import type { ContributionDomain } from './sources.ts'

/**
 * The loop's exposure marks and its harness catalog rows: applied only when the mcp plugin (tools.exposed) is loaded.
 * `defaults: true` on the catalog keeps `mcp.defaultExposures: false` dropping them.
 */
export const exposureDomain: ContributionDomain = {
  file: 'exposure.ts',
  order: 17,
  build: () =>
    Effect.succeed([
      ...[exposeTools({ name: 'agent-loop', entries: agentLoopExposures })].map(contribution =>
        contributeEach({ select: operation => operation.id === contribution.operationId, build: () => contribution.spec }),
      ),
      whenLoaded(exposeTools({ name: 'agent-loop-catalog', defaults: true, entries: catalogRows })),
    ]),
}
