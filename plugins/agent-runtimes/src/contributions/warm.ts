import type { Contribution, EachContribution } from '@notrecode/kernel/contribution'
import type { ContributionDomain, RuntimeSources } from './sources.ts'

/**
 * A warm Claude Code session's turns that went unposted are recovered through its own operations
 * (incident 2026-12-12-warm-unposted); a protocol whose sessions do not stay warm has none.
 */
const warm = (sources: RuntimeSources): ReadonlyArray<Contribution | EachContribution> => (sources.isClaudeCode ? sources.recoverWarmSessions : [])

export const warmDomain: ContributionDomain = { file: 'warm.ts', order: 8, build: warm }
