import { Effect } from 'effect'
import { questionContributions } from '../questions.ts'
import type { ContributionDomain } from './sources.ts'

/** Questions with choices that wait for the person's answer, as the inbox row, the timeline card and the MCP tools. */
export const questionsDomain: ContributionDomain = {
  file: 'questions.ts',
  order: 3,
  build: sources =>
    sources.questions.enabled ? Effect.map(questionContributions(sources.questions.options), contributions => [...contributions]) : Effect.succeed([]),
}
