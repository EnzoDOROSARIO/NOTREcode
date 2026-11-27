import type { AttentionItem } from './contracts.ts'

/** ISO time of epoch millis (`2026-11-27T19:00:00.000Z`), the one format a row prints. */
const isoTime = (millis: number): string => new Date(millis).toISOString()

/** The command that acts on a row (dogfooding F13: `Review: default finished (1 files)` named none). */
const nextCommand = (item: AttentionItem): string | undefined => {
  if (item.source?.kind === 'review') return `mao review show ${item.source.id}`
  if (item.runId === null) return undefined
  if (item.kind === 'needsApproval') return `mao runs approve ${item.runId}`
  if (item.kind === 'failed') return `mao runs show ${item.runId}`
  return undefined
}

/** One inbox row: id, needs-you, unread, kind, time, title, thread or run, and the command that acts on it. */
export const itemLine = (item: AttentionItem) => {
  const next = nextCommand(item)
  return [
    item.id,
    item.needsYou ? '!' : ' ',
    item.status === 'unread' ? '*' : ' ',
    item.kind,
    isoTime(item.updatedAt),
    item.title,
    item.runId === null ? (item.thread ?? '') : `run ${item.runId}`,
    ...(next === undefined ? [] : [next]),
  ].join('\t')
}
