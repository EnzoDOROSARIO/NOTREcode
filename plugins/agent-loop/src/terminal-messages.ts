import type { Message } from '@notrecode/threads/contracts'
import { ContextReminder } from './context-reminder.ts'
import { QuestionAnswers } from './question-answers.ts'

/**
 * How a terminal reads the messages the loop writes for its agent: the terminal UI's transcript and the history a resumed
 * REPL prints say the same words, from this one module. The web page draws the same parts with its own rows.
 */
export class TerminalMessages {
  /** The quiet line a message stands for, undefined when it is no context reminder. */
  static readonly notice = (parts: Message['parts']): string | undefined => ContextReminder.lineFor(parts)

  /** Each question and what was answered, one line each, undefined when the message holds no answers. */
  static readonly answers = (parts: Message['parts']): string | undefined => QuestionAnswers.linesFor(parts)
}
