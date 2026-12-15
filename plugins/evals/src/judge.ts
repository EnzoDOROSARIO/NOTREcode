import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { modelsInvoke } from '@notrecode/models/contracts'
import { Effect, Option, Ref, Schema, Stream } from 'effect'
import type { Judge } from './scorers.ts'

/**
 * A rubric grader: one model turn that reads only the task's prompt, the rubric and what the run left, never the run's
 * thread, and answers a score from 0 to 1 with a reason. `decide.ask` is the pass/fail seam; a rubric needs a graded
 * score, so this asks for one in the same isolated shape.
 */
const system = [
  'You grade the work of an AI coding agent against a rubric.',
  'Read the task the agent was given, the rubric and the submission. Score how fully the submission meets the rubric,',
  'from 0 (not at all) to 1 (every point met). Be strict: a point the submission does not show is not met.',
  'Answer with one JSON object and nothing else: {"score": <number from 0 to 1>, "reason": "<one or two sentences>"}',
].join('\n')

const Verdict = Schema.fromJsonString(Schema.Struct({ score: Schema.Number, reason: Schema.String }))

/** The verdict in a judge's answer: the outermost JSON object, so a fenced or prefaced answer still reads. */
const readVerdict = (answer: string) => {
  const start = answer.indexOf('{')
  const end = answer.lastIndexOf('}')
  return start === -1 || end < start ? Option.none() : Schema.decodeUnknownOption(Verdict)(answer.slice(start, end + 1))
}

/**
 * A verdict is one JSON line, but a reasoning model spends its thinking from the same cap first: under 400 tokens
 * DeepSeek Flash answered reasoning and no score on every call of the first real eval. Low effort and a 2 000 cap leave it
 * room; the estimate prices the whole cap.
 */
const maxOutputTokens = 2_000

/** Micro-dollars a call is guessed to spend before it starts: about four characters a token, the output at its cap. */
const guessOf = (content: string, price: { readonly inputPerMillion: number; readonly outputPerMillion: number }) =>
  Math.ceil(((content.length / 4 + 300) * price.inputPerMillion + maxOutputTokens * price.outputPerMillion) / 1_000_000)

/** What one judge scorer is guessed to spend, for the estimate shown before an eval starts. */
export const judgeGuessMicros = (price: { readonly inputPerMillion: number; readonly outputPerMillion: number }) => guessOf('x'.repeat(16_000), price)

/**
 * A judge bound to one model and one budget for a whole eval: a call whose guess would pass what is left scores 0 with
 * the reason instead of running, and each call adds what it actually spent.
 */
export const makeJudge = (input: {
  readonly kernel: KernelShape
  readonly model: string
  readonly budgetMicros: number
  readonly price: { readonly inputPerMillion: number; readonly outputPerMillion: number }
}) =>
  Effect.map(Ref.make(0), spent => {
    const judge: Judge = request =>
      Effect.gen(function* () {
        const content = [`## The task the agent was given\n${request.prompt}`, `## Rubric\n${request.rubric}`, `## Submission\n${request.submission}`].join(
          '\n\n',
        )
        const before = yield* Ref.get(spent)
        if (before + guessOf(content, input.price) > input.budgetMicros)
          return { score: 0, reason: `not judged: the judge budget of ${input.budgetMicros} µ$ is spent (${before} µ$ so far)` }
        const parts = yield* input.kernel
          .stream(modelsInvoke, { model: input.model, system, messages: [{ role: 'user', content }], maxOutputTokens, reasoningEffort: 'low' })
          .pipe(Stream.runCollect, Effect.result)
        if (parts._tag === 'Failure') return { score: 0, reason: `the judge ${input.model} failed: ${parts.failure.message}` }
        const finish = parts.success.find(part => part._tag === 'Finish')
        yield* Ref.update(spent, total => total + (finish?.costMicros ?? 0))

        const answer = parts.success.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join('')
        return Option.match(readVerdict(answer), {
          onNone: () => ({
            score: 0,
            reason:
              finish?.reason === 'length'
                ? `the judge ${input.model} ran out of output before its verdict: pick a judge that reasons less`
                : `the judge answered no score: ${answer.slice(0, 200)}`,
          }),
          onSome: verdict => verdict,
        })
      }).pipe(Effect.withSpan('eval judge call', { attributes: { model: input.model } }))
    return { judge, spent: Ref.get(spent) }
  })
