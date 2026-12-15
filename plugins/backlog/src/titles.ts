import { contribute, type Contribution } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { modelsInvoke } from '@notrecode/models/contracts'
import { readTitle } from '@notrecode/thread-titles/prompt'
import { Cause, Effect, Stream } from 'effect'
import { BacklogFailure, backlogCapture, backlogGet, backlogSuggestTitle, backlogTitling, backlogUpdate, type Item, type TitleSuggestion } from './contracts.ts'
import type { TitleRoute } from './settings.ts'

/**
 * Generated item titles, the thread-titles plugin's mechanism on the backlog (`@notrecode/thread-titles`, itself ported
 * from DSH's `dsh-session-title`): a seam (`backlog.suggestTitle`) whose default implementation asks the routes the owner
 * picked, and an observer that retitles what `backlog.capture` just made. Nothing runs, and no model is chosen, until
 * `titleRoutes` names one: the owner decides what spends the tokens.
 */

/** Output tokens one title may spend: a line, and room for a model that thinks first (thread-titles' default). */
const maxOutputTokens = 200

/** Characters of the description the model reads: enough to name the work, never a whole pasted log. */
const bodyChars = 2_000

/** A first line longer than this is a sentence to read, not a title to scan. */
const longTitle = 60

const titleSystem = [
  'Create a concise title for a backlog item (a task, bug or idea) from the text the person captured.',
  'Return only the title on one line, in plain natural-language text, with no quotes, prefix, explanation, Markdown, XML or terminal control codes.',
  'Use the language of the captured text, and keep the identifiers it names (b:k3f9, file names, issue keys).',
  'Aim for about 6 words in non-CJK languages or 12 CJK characters.',
].join('\n')

const titlePrompt = (item: Item) =>
  `Generate the item title from this JSON capture:\n${JSON.stringify({ firstLine: item.title, description: item.body.slice(0, bodyChars) })}`

/** The default `backlog.suggestTitle`: one call along the configured routes, read as thread-titles reads its answer. */
const suggestion = (routes: ReadonlyArray<TitleRoute>) => (input: typeof backlogSuggestTitle.input.Type) =>
  Effect.gen(function* () {
    const first = routes[0]
    if (first === undefined)
      return yield* new BacklogFailure({
        message: 'no model is configured to title backlog items',
        hint: 'Pick a model (and the account that pays for it, or any) under Settings › Plugins › Backlog › Title routes.',
      })
    const kernel = yield* Kernel
    const item = (yield* kernel.invoke(backlogGet, { id: input.id })).item
    const parts = yield* kernel
      .stream(modelsInvoke, {
        model: first.model,
        routes,
        system: titleSystem,
        messages: [{ role: 'user', content: titlePrompt(item) }],
        maxOutputTokens,
      })
      .pipe(
        Stream.runCollect,
        Effect.mapError(
          error =>
            new BacklogFailure({
              message: `the title model ${first.model} failed: ${error.message}`,
              hint: 'Retry the capture later, or add another route under Settings › Plugins › Backlog › Title routes.',
            }),
        ),
      )
    const answer = parts.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join('')
    const title = readTitle(answer).replace(/\s+/gu, ' ').slice(0, 200).trim()
    const finish = parts.find(part => part._tag === 'Finish')
    if (title === '' || finish === undefined)
      return yield* new BacklogFailure({
        message: `the title model ${first.model} answered no title`,
        hint: 'Retry once; if it happens again, pick another model under Settings › Plugins › Backlog › Title routes.',
      })

    return { title, model: finish.model, costMicros: finish.costMicros } satisfies TitleSuggestion
  }).pipe(Effect.withSpan('backlog title suggest', { attributes: { itemId: input.id } }))

/**
 * A captured item, retitled once: only one worth it (a description, or a first line too long to scan), only while its
 * title is still the one the capture gave it, read again just before the rename so an edit made meanwhile wins. The first
 * line moves to the top of the description, so nothing the person wrote is lost.
 */
const retitle = (captured: Item) =>
  Effect.gen(function* () {
    if (captured.body.trim() === '' && captured.title.length <= longTitle) return
    const kernel = yield* Kernel
    const suggested = yield* kernel.invoke(backlogSuggestTitle, { id: captured.id })
    if (suggested.title === captured.title) return
    const current = (yield* kernel.invoke(backlogGet, { id: captured.id })).item
    if (current.title !== captured.title) return
    yield* kernel.invoke(backlogUpdate, {
      id: current.id,
      title: suggested.title,
      body: current.body === '' ? captured.title : `${captured.title}\n\n${current.body}`,
      expectedRevision: current.revision,
    })
  }).pipe(
    Effect.catchCause(cause =>
      Effect.logWarning(
        `backlog b:${captured.id} keeps its captured title: ${Cause.pretty(cause)}; rename it on its page, or check the title routes in Settings › Plugins › Backlog`,
      ),
    ),
    Effect.withSpan('backlog title retitle', { attributes: { itemId: captured.id } }),
  )

/** The seam's default and the capture observer; none while no route is configured, so a capture never spends a token. */
export const titleContributions = (routes: ReadonlyArray<TitleRoute>): ReadonlyArray<Contribution> => [
  contribute(backlogSuggestTitle).impl({ name: 'model', strength: 'default', run: suggestion(routes) }),
  contribute(backlogTitling).impl({ name: 'settings', strength: 'default', run: () => Effect.succeed({ configured: routes.length > 0 }) }),
  ...(routes.length === 0
    ? []
    : [
        contribute(backlogCapture).observe({
          name: 'title-captured',
          tap: event => (event._tag === 'Succeeded' ? Effect.forEach(event.output, retitle, { discard: true }) : Effect.void),
        }),
      ]),
]
