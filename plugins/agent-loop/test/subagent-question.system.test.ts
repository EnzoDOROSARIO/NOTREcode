import { assert, describe, it } from '@effect/vitest'
import { notreCli, openSession, platform, seeAttached, seeCount, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'
import { Effect, FileSystem, Path, Schedule, Schema } from 'effect'

type Page = Parameters<typeof seeVisible>[0]

/**
 * What a subagent asks its parent, for real: an agent in a delegated thread asks, which wakes the parent agent in its own
 * thread, and that message is the card. What only a browser shows: nothing runs past the card's edge at 1280 and 390 px, a
 * phone's buttons take a finger, no id is on the page while the agent's text is folded, and an answer given elsewhere
 * reaches the open page.
 *
 * Screenshots under `plugins/agent-loop/artifacts/subagent-question/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const questions = [
  {
    question: 'The menu of a tab has room for one more line. Which shortcut should **close a tab**?',
    options: [
      { label: 'Cmd+W', recommended: true, description: 'what every browser does; the desktop app can take it, a page cannot' },
      { label: 'Alt+W', description: 'free everywhere, but nobody guesses it' },
    ],
  },
  { question: 'Should a closed tab come back with the same key and Shift?', options: [{ label: 'Yes' }, { label: 'No' }] },
]

/** What each width's subagent is told: its own words, so no conversation takes a turn scripted for the other. */
const task = (viewport: Viewport) => `Find a shortcut for the ${viewport.name}`

// A conversation's turns are found by its first message: the parent's second one answers what woke it, the subagent's
// third one what the answer woke.
const script = JSON.stringify(
  viewports.flatMap(viewport => [
    { match: task(viewport), toolCalls: [{ name: 'questions_ask', params: { questions, wait: false } }] },
    { match: task(viewport), text: ['Asked. I go on with the menu.'] },
    { match: task(viewport), text: ['Cmd+W it is.'] },
    { match: 'Plan the tabs', text: ['I will look at how the browsers do it first.'] },
    { match: 'Plan the tabs', text: ['I have to look at the desktop app before I answer.'] },
  ]),
)

const Created = Schema.Struct({ id: Schema.String })
const Listed = Schema.Array(Schema.Struct({ id: Schema.String, question: Schema.String, threadId: Schema.NullOr(Schema.String) }))

const card = '[data-part="subagent-card"]'

/** What runs past the card's edge, and the buttons a finger cannot press. */
const measured = (page: Page) =>
  Effect.promise(() =>
    page
      .locator(card)
      .first()
      .evaluate(element => {
        const edge = element.getBoundingClientRect()
        const inside = [...element.querySelectorAll('*')].map(node => ({ node, box: node.getBoundingClientRect() }))
        return {
          past: inside.filter(({ box }) => box.right > edge.right + 1).map(({ node }) => node.textContent),
          small: inside.filter(({ node, box }) => node.localName === 'button' && box.height < 44).map(({ node }) => node.textContent),
        }
      }),
  )

describe('web: what a subagent asks its parent', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws who asks, the choices and the state, at both widths, and follows the answer',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { home, open, pageErrors, invoke, paths } = yield* openSession(script, { artifacts: path.resolve(import.meta.dirname, '..', 'artifacts') })
          yield* fs.makeDirectory(path.join(paths.artifacts, 'subagent-question'), { recursive: true })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['questions.ask'] }] })
          const thread = (title: string) => Effect.map(invoke('threads.create', { title }), made => Schema.decodeUnknownSync(Created)(made).id)

          for (const viewport of viewports) {
            const parent = yield* thread('Tabs')
            const child = yield* thread('Close a tab')
            // No page may link threads (`threads.link` is a delegation's own write): the command line does.
            yield* notreCli(home, ['ops', 'run', 'threads.link', JSON.stringify({ threadId: child, parentId: parent, kind: 'delegation' })])
            yield* invoke('messages.send', { thread: parent, parts: [{ _tag: 'Text', text: 'Plan the tabs' }] })
            // The parent's own turn first: a question wakes the agent that served its thread last.
            yield* invoke('agent.run', { threadId: parent, agent: 'default', wait: true })
            yield* invoke('messages.send', { thread: child, parts: [{ _tag: 'Text', text: task(viewport) }] })
            yield* invoke('agent.run', { threadId: child, agent: 'default', wait: true })
            const asked = yield* Effect.map(invoke('questions.list', {}), listed =>
              Schema.decodeUnknownSync(Listed)(listed).filter(question => question.threadId === child),
            ).pipe(Effect.repeat({ schedule: Schedule.spaced('200 millis'), until: found => found.length === 2 }), Effect.timeout('30 seconds'))

            const page = yield* open(viewport)
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(parent)}`))
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* seeVisible(page, card, 30_000)
            yield* seeText(page, '[data-part="subagent-asker"]', 'Close a tab')
            yield* seeCount(page, '[data-part="subagent-question"][data-state="waiting"]', 2)
            const box = yield* measured(page)
            assert.deepStrictEqual(box.past, [], `${viewport.name}: nothing runs past the card`)
            if (viewport.touch === true) assert.deepStrictEqual(box.small, [], `${viewport.name}: each button takes a finger`)
            const words = yield* Effect.promise(() => page.locator('#messages').innerText())
            assert.notInclude(words, asked[0]?.id ?? '?', `${viewport.name}: no id is drawn`)
            assert.notInclude(words, 'questions.answerSubagent', `${viewport.name}: nor the agent's instructions`)
            // The thread opens at its end: on a phone who asks is above the fold.
            yield* Effect.promise(() => page.locator('[data-part="subagent-head"]').evaluate(head => head.scrollIntoView({ block: 'center' })))
            yield* paths.shoot(page, `subagent-question/${viewport.name}-waiting.png`)

            const first = asked.find(question => question.question === questions[0]?.question)
            yield* invoke('questions.answer', { id: first?.id ?? '', selected: ['Cmd+W'], custom: 'in the desktop app only' })
            yield* seeCount(page, '[data-part="subagent-question"][data-state="answered"]', 1)
            yield* paths.shoot(page, `subagent-question/${viewport.name}-answered.png`)
            yield* Effect.promise(() => page.locator('[data-part="subagent-fold"]').click())
            yield* seeText(page, '[data-part="subagent-text"]', 'questions.answerSubagent')
            assert.deepStrictEqual((yield* measured(page)).past, [], `${viewport.name}: nor when the agent's text is open`)
            yield* paths.shoot(page, `subagent-question/${viewport.name}-open.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, a delegated question and its card at two widths.
      120_000,
    )
  })
})
