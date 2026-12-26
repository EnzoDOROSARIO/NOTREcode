const agreement =
  /^(?:(?:ah|oh|well|yes|yep|yeah|ok(?:ay)?|exactly|fine|thanks?|done|sure|its fine|it's fine|i think)[\s,.!]+)*(?:yes|yep|yeah|ok(?:ay)?|exactly|fine|thanks?|done|sure|its fine|it's fine|i think)[\s,.!]*$/iu
const continuation = /^(?:megacook (?:this|that|it)|do (?:this|that|it)(?: for me)?(?: btw)?(?: if still needed)?)[.!]*$/iu
const request =
  /^(?:can|could|would) (?:you|u|we) (?:please |just )?(?:add|remove|clean ?up|ship|make|fix|do|run|change|update|send|remind|create|move|delete|implement)\b/iu
const question = /\?|^(?:why|where|when|who|whose|how (?:do|did|can|is|are|much|many)|what(?:'s|s| is| are| do| did)|did (?:you|u)|is there|are there|wdyt)\b/iu
const pointer = /\b(?:this|that|it|these|those|here)\b/iu

const clipped = (text: string) => (text.length <= 100 ? text : text.slice(0, 97).replace(/\s+\S*$/u, '') + '…')

/** What an ask's own words say about it: word lists and the question mark, English only, no model call. */
export class AskLanguage {
  /** "ah yes exactly": agreement alone asks for nothing. */
  static agrees = (text: string) => agreement.test(text)

  /** "megacook this.": a bare go-ahead for what was said before it. */
  static continues = (text: string) => continuation.test(text)

  /** Whether a sentence names its subject only by pointing at it ("is this fixed now?"): no other ask takes its subject from it. */
  static pointsBack = (text: string) => continuation.test(text) || (text.length < 45 && pointer.test(text))

  /** Whether the person waits for an answer; "can you add a filter?" waits for work instead. */
  static asksForAnswer = (text: string) => {
    const words = text.replace(/https?:\/\/\S+|`[^`]*`/gu, '').trim()
    return !request.test(words) && question.test(words)
  }

  /** The person's words first; what they point at follows, and stands alone for a bare go-ahead. */
  static title = (text: string, context?: string) => {
    const own = text.replace(/\s+/gu, ' ').trim()
    if (!context || !AskLanguage.pointsBack(own)) return clipped(own)
    const subject = context.replace(/\s+/gu, ' ').trim()
    return clipped(continuation.test(own) ? subject : `${own} · ${subject}`)
  }
}
