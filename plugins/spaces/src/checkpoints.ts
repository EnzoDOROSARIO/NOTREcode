import type { PageRevision } from './contracts.ts'

/**
 * When a person's page edit earns a revision, decided from what this process already knows: the newest revision's author
 * and time, both kept in memory. It never reads storage, because it runs on every keystroke of every owned page.
 *
 * One revision once the author changes (a second person, or a person after an agent) or once the window passed, so a live
 * editor costs one row a minute instead of one per character.
 */
export const checkpointDue = (input: {
  readonly now: number
  readonly last: Pick<PageRevision, 'at' | 'author'> | undefined
  readonly author: string
  readonly checkpointSeconds: number
}): boolean => input.last === undefined || input.author !== input.last.author || input.now - input.last.at >= input.checkpointSeconds * 1_000
