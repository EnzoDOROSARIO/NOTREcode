import { Effect, Schema } from 'effect'
import { KernelClient } from './client.ts'

/** The read of the values a page draws: its operation is the config plugin's, its keys are the caller's. */
export const configValues = 'config.values'

/** The answer: a value per declared setting, and nothing of where it came from. */
const Values = Schema.Struct({ values: Schema.Record(Schema.String, Schema.Json) })

const decodeValues = Schema.decodeUnknownEffect(Values)

/**
 * An answer that is not `config.values`' shape. It fails rather than reading as no values: an empty answer would look like
 * every setting at its default, which is a wrong answer the view would draw as the truth. Each caller keeps its own default.
 */
class ValuesUnreadable extends Schema.TaggedError<ValuesUnreadable>()('ValuesUnreadable', {
  operation: Schema.String,
  hint: Schema.String,
}) {}

/** The answer's values, read by a view's keys: the reads of this file, and their test, share it. */
export class ValueAnswers {
  /** The values of `keys`, in that order; `undefined` for one the server does not answer (its plugin is switched off). */
  static pick(keys: ReadonlyArray<string>) {
    return (answer: Schema.Json) =>
      decodeValues(answer).pipe(
        Effect.mapError(
          () =>
            new ValuesUnreadable({
              operation: configValues,
              hint: 'Run `notre doctor` to see whether the config plugin answers; the page keeps its defaults until it does.',
            }),
        ),
        Effect.map(({ values }) => {
          const byKey = new Map(Object.entries(values))

          return keys.map(key => byKey.get(key))
        }),
      )
  }
}

/**
 * The settings a page's views draw, as values: each plugin declares the ones the page reads (`pageSettings`) and one
 * `config.values` answers them all, so opening a thread asks once for what it draws instead of one `config.get` per view
 * and field (which carried each setting's layers, about 450 B, to show a value). The page's client keeps the answer until
 * a setting changes (`followed-reads.ts`), and two views asking the same read cost no second call.
 *
 * A setting whose plugin is switched off is `undefined`, and the view keeps its default. For a setting of its own: a
 * thread's or a project's value is a read of its own (`readThreadSettings`). Where a view needs more than the value (where
 * it came from, the layers that set it), it reads `config.get`.
 */
export const readSettings = (keys: ReadonlyArray<string>) =>
  KernelClient.use(client => client.invokeById(configValues, {}, { readOnly: true }).pipe(Effect.flatMap(ValueAnswers.pick(keys))))

/**
 * The same for one thread: only the declared settings a thread may set, with that thread's value over the installation's.
 * Every view of the thread is answered by one call.
 */
export const readThreadSettings = (thread: string, keys: ReadonlyArray<string>) =>
  KernelClient.use(client => client.invokeById(configValues, { thread }, { readOnly: true }).pipe(Effect.flatMap(ValueAnswers.pick(keys))))
