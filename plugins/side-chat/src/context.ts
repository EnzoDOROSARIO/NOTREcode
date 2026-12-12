import type { Message } from '@notrecode/threads/contracts'

export interface TranscriptContextInput {
  readonly parent: { readonly threadId: string; readonly title: string }
  readonly messages: ReadonlyArray<Message>
  readonly question: string
  /** The whole block is cut to this many characters, dropping the oldest lines first. */
  readonly maxChars: number
  /** One message keeps at most this many characters. */
  readonly maxLineChars: number
}

/** One transcript line: who wrote it and what they said, clipped so one long message cannot crowd out the rest. */
const lineOf = (message: Message, maxLineChars: number): string | undefined => {
  const text = SideChatText.textOf(message).trim()
  if (text === '') return undefined
  const clipped = text.length <= maxLineChars ? text : `${text.slice(0, maxLineChars)}…`
  return `${message.author.id}: ${clipped}`
}

/** The words a side chat carries: the parent transcript as read-only context, and the note a promoted answer becomes. */
export class SideChatText {
  /** The visible text of a message: every `Text` part, joined. Tool calls and results carry no text. */
  static readonly textOf = (message: Message): string => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')

  /**
   * The message a side chat asks with: the parent thread's transcript as read-only context, then the question. It names
   * the parent and says not to post into it, so a turn that answers here never mistakes the context for a place to write.
   * Oldest lines are dropped first, so the newest part of the transcript survives the cut.
   */
  static readonly transcript = (input: TranscriptContextInput): string => {
    const header = `[side chat about “${input.parent.title}” (${input.parent.threadId}). The transcript below is read-only context: answer from it, and never post into that thread.]`
    const footer = `Question: ${input.question}`
    const lines = input.messages.map(message => lineOf(message, input.maxLineChars)).filter((line): line is string => line !== undefined)
    const room = Math.max(0, input.maxChars - header.length - footer.length - 4)
    const kept: Array<string> = []
    let used = 0
    for (const line of [...lines].reverse()) {
      if (used + line.length + 1 > room) break
      kept.unshift(line)
      used += line.length + 1
    }
    const dropped = lines.length - kept.length
    const transcript =
      kept.length === 0 ? ['(the thread has no readable messages yet)'] : [...(dropped === 0 ? [] : [`… ${dropped} earlier message(s) left out`]), ...kept]
    return [header, '', ...transcript, '', footer].join('\n')
  }

  /**
   * The note promoted answers become: their text under a line that says where they came from. One answer reads as that
   * one answer; several are listed in the order given, separated so each stays readable on its own.
   */
  static readonly promotedNote = (input: { readonly sideChatThreadId: string; readonly answers: ReadonlyArray<string> }): string => {
    const answers = input.answers.map(answer => answer.trim())
    if (answers.length === 1) return `From a side chat (${input.sideChatThreadId}):\n\n${answers[0]}`
    return `From a side chat (${input.sideChatThreadId}), ${answers.length} answers:\n\n${answers.join('\n\n---\n\n')}`
  }
}
