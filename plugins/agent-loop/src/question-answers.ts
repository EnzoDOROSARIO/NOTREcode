import { Schema } from 'effect'
import type { Question } from './question-contracts.ts'

/**
 * The answers a person gave together, as the message their asking thread gets: one `Extension` part the page draws, and
 * the text an agent reads, which names each question's id, its choice and the person's own words.
 */
const partKind = 'agent-loop.answers'

const GivenAnswer = Schema.Struct({
  questionId: Schema.String,
  question: Schema.String,
  header: Schema.optionalKey(Schema.String),
  /** Neither a choice nor words: the person skipped it. */
  selected: Schema.Array(Schema.String),
  custom: Schema.NullOr(Schema.String),
  /** `late`: the question had expired; `recommended`: nobody answered in time, so its recommended option applies. */
  how: Schema.Literals(['answered', 'late', 'recommended']),
})
export type GivenAnswer = typeof GivenAnswer.Type

const Data = Schema.Struct({ answers: Schema.NonEmptyArray(GivenAnswer) })

const of = (question: Question): GivenAnswer => ({
  questionId: question.id,
  question: question.question,
  ...(question.header === undefined || question.header === '' ? {} : { header: question.header }),
  selected: question.answer?.selected ?? [],
  custom: question.answer?.custom ?? null,
  how: question.answer?.via === 'recommended' ? 'recommended' : question.detached === true ? 'answered' : 'late',
})

const said = (answer: GivenAnswer) => [...answer.selected, ...(answer.custom === null ? [] : [`“${answer.custom}”`])].join(', ') || 'skipped it'

const line = (answer: GivenAnswer) => {
  const named = `Question ${answer.questionId} (“${answer.question.split('\n')[0] ?? ''}”)`
  if (answer.how === 'recommended') return `[answer] ${named} timed out without an answer, so its recommended option applies: ${said(answer)}.`
  if (answer.how === 'late') return `[late answer] ${named} expired before the user answered: ${said(answer)}.`
  return `[answer] ${named}: ${said(answer)}.`
}

/** One answer reads as its line; several say how many they are, then one line each. */
const text = (answers: ReadonlyArray<GivenAnswer>) => {
  const lines = answers.map(line)
  return lines.length === 1 ? (lines[0] ?? '') : [`${String(lines.length)} answers, sent together:`, ...lines].join('\n\n')
}

export class QuestionAnswers {
  static readonly partKind = partKind
  static readonly Data = Data
  static readonly decode = Schema.decodeUnknownOption(Data)
  static readonly of = of
  static readonly text = text
}
