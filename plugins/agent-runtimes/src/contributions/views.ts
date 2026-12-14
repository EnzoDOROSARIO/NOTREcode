import type { Contribution, EachContribution } from '@notrecode/kernel/contribution'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { cliQuestionApprovalView, cliToolViews } from '../tool-views.ts'
import type { ContributionDomain, RuntimeSources } from './sources.ts'

/**
 * The CLI's own tools read like notrecode's in the timeline: this runtime declares its protocol's rows, and a protocol
 * whose turns ask questions also says how a run waiting on one is answered.
 */
const views = (sources: RuntimeSources): ReadonlyArray<Contribution | EachContribution> => {
  const rows = [
    ...cliToolViews(sources.pluginId, sources.protocol),
    ...(sources.protocol.asksQuestions === true ? [cliQuestionApprovalView(sources.pluginId)] : []),
  ]

  return rows.length === 0 ? [] : [contributeUi({ plugin: sources.pluginId, entries: rows })]
}

export const viewsDomain: ContributionDomain = { file: 'views.ts', order: 1, build: views }
