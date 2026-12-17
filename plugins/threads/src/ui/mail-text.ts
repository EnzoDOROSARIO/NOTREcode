/**
 * A message another agent sent with `agents_send`, as the mail plugin posts it into the recipient's thread
 * (`plugins/agent-mail/src/plugin.ts` `textOf`): the sender, the mail it answers, the body, and the line telling the model
 * how to answer, which a person reading the thread does not need.
 */

export interface MailText {
  readonly id: string
  readonly from: string
  readonly replyTo: string | null
  readonly body: string
}

const mailPattern = /^Message (\S+) from (.+?)(?: \(reply to (\S+)\))?:\n\n([\s\S]*?)\n\nAnswer it with agents_send \{[^\n]*\}\.$/u

const parse = (text: string): MailText | null => {
  const match = mailPattern.exec(text)
  if (match === null) return null
  return { id: match[1] ?? '', from: match[2] ?? '', replyTo: match[3] ?? null, body: match[4] ?? '' }
}

/** Two mails one card can stand for: one sender, one body (an agent answering N queued mails with the same words). */
const repeats = (left: MailText, right: MailText) => left.from === right.from && left.body === right.body

export class MailTexts {
  static readonly parse = parse
  static readonly repeats = repeats
}
