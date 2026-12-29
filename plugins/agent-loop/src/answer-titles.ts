import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesList, threadsTurns } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { QuestionAnswers } from './question-answers.ts'
import { SubagentQuestions } from './subagent-question.ts'

/** How the text an agent reads begins, in one line: one answer, several sent together, or what a subagent asks. */
const answersLabel = new RegExp(String.raw`${QuestionAnswers.oldText}|^\d+ answers, sent together: \[|${SubagentQuestions.oldText}`, 'u')

/** A turn's title as `threads.turns` promises it: one line of at most this many characters. */
const maxLabel = 120

const oneLine = (text: string) => {
  const line = text.replaceAll('\n', ' · ')
  return line.length > maxLabel ? `${line.slice(0, maxLabel - 1)}…` : line
}

/**
 * A turn that answers or a subagent's question opened is named by the questions and what was said, as the timeline and the terminals show it: the
 * kept label is the text the agent reads, ids included. It is cut before it names them all, so the message itself is
 * read, as the caller; one that cannot be read keeps the label it had. Before the redactions, which then see the title.
 */
export const answerTitles = contribute(threadsTurns).finalize({
  name: 'answers-by-question',
  map: page =>
    Effect.gen(function* () {
      if (!page.turns.some(turn => answersLabel.test(turn.label))) return page
      const kernel = yield* Kernel
      const turns = yield* Effect.forEach(page.turns, turn =>
        !answersLabel.test(turn.label)
          ? Effect.succeed(turn)
          : kernel.invoke(messagesList, { thread: page.thread, cursor: turn.seq - 1, limit: 1 }).pipe(
              Effect.map(({ messages: [message] }) => {
                const lines = message?.seq === turn.seq ? (QuestionAnswers.linesFor(message.parts) ?? SubagentQuestions.linesFor(message.parts)) : undefined
                return lines === undefined ? turn : { ...turn, label: oneLine(lines) }
              }),
              Effect.orElseSucceed(() => turn),
            ),
      )

      return { ...page, turns }
    }),
})
