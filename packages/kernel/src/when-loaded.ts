import { type Contribution, contributeEach, type EachContribution } from './contribution.ts'

/**
 * Contributes only when the target operation is in the generation. The kernel rejects a contribution to an operation
 * nobody registered (and with it the whole generation), so a plugin binding to an operation another plugin defines
 * (mcp's `tools.exposed`, the layout's `ui.contributions`) would otherwise fail to load without that plugin. Expanded
 * when the generation is built, an unmatched declaration is skipped instead.
 */
export const whenLoaded = (contribution: Contribution): EachContribution =>
  contributeEach({
    only: contribution.operationId,
    select: operation => operation.id === contribution.operationId,
    build: () => contribution.spec,
  })
