import type { AttentionItem } from '@maocode/inbox/contracts'
import { formats } from './format.ts'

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
    formats.isoTime(item.updatedAt),
    item.title,
    item.runId === null ? (item.thread ?? '') : `run ${item.runId}`,
    ...(next === undefined ? [] : [next]),
  ].join('\t')
}
