import { type Contribution, contributeEach, type EachContribution } from '@maocode/kernel'

/**
 * Contributes only when the target operation is in the generation. The kernel rejects a contribution to an operation
 * nobody registered (and with it the whole generation), so a plugin marking an optional operation (mcp's
 * `tools.exposed`, the workbench's `ui.contributions`) would fail to load in a kernel without the plugin that defines
 * it. Expanded when the generation is built, an unmatched declaration is skipped instead.
 */
export const whenLoaded = (contribution: Contribution): EachContribution =>
  contributeEach({ select: operation => operation.id === contribution.operationId, build: () => contribution.spec })
