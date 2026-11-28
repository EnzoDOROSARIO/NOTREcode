import { Option, Schema } from 'effect'

/**
 * The judge turn's fixed words and the only shape a verdict may arrive in. Pure, so the parsing rules are tested
 * without a provider: a judge that rambles is a refusal with a reason, never a pass.
 */

/** What the judge model is told, once for every adapter that speaks the same protocol. */
export const judgeSystem = [
  'You are a judge. You see one question, the criteria a pass requires, and the evidence for them.',
  'Decide only from that evidence: nothing is passed because it sounds plausible or because the work was long.',
  'Answer with one JSON object and nothing else: {"verdict":"pass"} or {"verdict":"fail","reason":"..."}.',
  'A criterion the evidence does not show is a fail. Name what is missing in the reason.',
].join('\n')

/** What the caller asked, rendered as the judge's one user message. */
export const judgePrompt = (input: { readonly question: string; readonly criteria: string; readonly evidence?: string | undefined }) =>
  [
    `Question: ${input.question}`,
    `Criteria: ${input.criteria}`,
    input.evidence === undefined ? 'Evidence: none given; judge on the criteria alone.' : `Evidence:\n${input.evidence}`,
  ].join('\n\n')

const Answer = Schema.Struct({ verdict: Schema.String, reason: Schema.optionalKey(Schema.String) })
const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Answer))

export type VerdictRead =
  | { readonly _tag: 'Verdict'; readonly verdict: 'pass' | 'fail'; readonly reason: string }
  | { readonly _tag: 'Empty' }
  | { readonly _tag: 'Unreadable'; readonly answer: string }
  | { readonly _tag: 'Unknown'; readonly answer: string; readonly verdict: string }

/** The one JSON object a judge answered, when the answer holds exactly that. */
const objectIn = (text: string): Option.Option<string> => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  return start === -1 || end <= start ? Option.none() : Option.some(text.slice(start, end + 1))
}

/**
 * Reads a judge's answer: `pass` / `fail` as the words say, anything else is `Unknown` (a verdict nobody can act on),
 * and prose without a JSON object is `Unreadable`. An empty answer is `Empty`, which the caller reports as a refusal.
 */
export const readVerdict = (answer: string): VerdictRead => {
  const trimmed = answer.trim()
  if (trimmed === '') return { _tag: 'Empty' }
  const object = objectIn(trimmed)
  if (Option.isNone(object)) return { _tag: 'Unreadable', answer: trimmed.slice(0, 500) }
  const decoded = decodeAnswer(object.value)
  if (Option.isNone(decoded)) return { _tag: 'Unreadable', answer: trimmed.slice(0, 500) }
  const verdict = decoded.value.verdict.trim().toLowerCase()
  const reason = decoded.value.reason?.trim() ?? ''
  if (verdict === 'pass' || verdict === 'fail') return { _tag: 'Verdict', verdict, reason }
  return { _tag: 'Unknown', answer: trimmed.slice(0, 500), verdict }
}
