import type { Message } from '@notrecode/threads/contracts'

/**
 * The journal seqs a thread no longer holds: a committed step that saw messages up to `promptThrough` (or posted its
 * results at `messageSeq`) cannot be resumed on a thread that lost those messages.
 */
export const missingJournalMessages = (input: {
  readonly messages: ReadonlyArray<Message>
  readonly seqs: ReadonlyArray<number | null | undefined>
}): ReadonlyArray<number> => {
  const known = new Set(input.messages.map(message => message.seq))
  return input.seqs.flatMap(seq => (seq === null || seq === undefined || seq <= 0 || known.has(seq) ? [] : [seq]))
}
