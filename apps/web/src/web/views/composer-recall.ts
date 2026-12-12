import type { Message } from '@notrecode/threads/contracts'
import { Schema } from 'effect'

/**
 * ↑ recall in the message box, ported from DSH's rich composer (`@dshfiles/rich-composer` `prompt-recall.ts`): the
 * thread's own messages, read from the ones the thread view holds, so nothing new is stored. Recall starts only from an
 * empty draft; while the recalled text is unedited, `older` goes back, `newer` goes forward and past the newest returns
 * the empty draft, and `leave` returns it at once. Editing the recalled text ends the recall.
 */

export const RecallStep = Schema.Literals(['older', 'newer', 'leave'])
export type RecallStep = typeof RecallStep.Type

/** Which of the thread's messages the box shows (0 is the newest) and the text it showed, `null` while not recalling. */
export const ComposerRecall = Schema.NullOr(Schema.Struct({ index: Schema.Number, shown: Schema.String }))
export type ComposerRecall = typeof ComposerRecall.Type

const textOf = (message: Message) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')

/** The person's messages, newest first, each text once; a mention is the token its text holds. */
const promptsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<string> => {
  const seen = new Set<string>()
  const prompts: Array<string> = []
  for (const message of messages.toReversed()) {
    if (message.author.kind !== 'human') continue
    const text = textOf(message)
    if (text.trim() === '' || seen.has(text)) continue
    seen.add(text)
    prompts.push(text)
  }
  return prompts
}

/** Whether the box still shows what the recall put there: an edit ends it. */
const recalling = (recall: ComposerRecall, draft: string): boolean => recall !== null && recall.shown === draft

const left = { draft: '', recall: null }

/** The draft and recall after one step, or `null` when the step does nothing and the key keeps its ordinary meaning. */
const recallStep = (input: {
  readonly draft: string
  readonly recall: ComposerRecall
  readonly step: RecallStep
  readonly prompts: ReadonlyArray<string>
}): { readonly draft: string; readonly recall: ComposerRecall } | null => {
  const current = recalling(input.recall, input.draft) ? input.recall : null
  if (current === null) {
    const newest = input.prompts[0]
    if (input.step !== 'older' || input.draft.trim() !== '' || newest === undefined) return null
    return { draft: newest, recall: { index: 0, shown: newest } }
  }
  if (input.step === 'leave') return left
  const index = current.index + (input.step === 'older' ? 1 : -1)
  if (index < 0) return left
  const shown = input.prompts[index]
  return shown === undefined ? null : { draft: shown, recall: { index, shown } }
}

export class PromptRecall {
  static readonly prompts = promptsOf
  static readonly showing = recalling
  static readonly step = recallStep
}
