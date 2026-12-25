import { UploadAnswer } from '@notrecode/threads/web/answer-files'
import { Component } from '@effect/ui'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { Layer } from 'effect'
import { AnswerQuestion, AnswerQuestions, QuestionCardNoDeps, QuestionPlace } from './question-card.ts'

/**
 * The questions nobody waits for (`questions.ask` with `wait: false`), as a band of Status: the question card's form,
 * holding the ones the composer does not. The thread's one line says how many there are (`questionBand`).
 */
const inStatus = Layer.succeed(QuestionPlace, 'status')

const QuestionStatus = QuestionCardNoDeps.pipe(
  Component.provide([inStatus, UploadAnswer.layer, AnswerQuestion.layer, AnswerQuestions.layer.pipe(Layer.provide(inStatus))], {
    local: true,
  }),
)

export default { component: QuestionStatus, events: IslandEvents } satisfies IslandModule
