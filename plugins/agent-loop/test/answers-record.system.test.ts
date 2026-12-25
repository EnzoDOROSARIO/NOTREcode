import { assert, describe, it } from '@effect/vitest'
import { openSession, platform, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { type GivenAnswer, QuestionAnswers } from '../src/question-answers.ts'

type Page = Parameters<typeof seeVisible>[0]

/**
 * The answers a person gave, in the real thread at 1280 and 390 px, light and dark: nine sent together, one alone, and
 * three stored as text before answers had a part of their own. What only a browser shows: the record keeps the person's
 * side, nothing runs past its edge, no text is cut in a row that does not open, a phone's rows take a finger, and no id is
 * on the page.
 *
 * Screenshots under `plugins/agent-loop/artifacts/answers-record/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 900, colorScheme: 'light' },
  { name: 'desktop-dark', width: 1280, height: 900, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true },
  { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark', touch: true },
]

const given = (index: number, answer: Pick<GivenAnswer, 'question' | 'selected'> & Partial<GivenAnswer>): GivenAnswer => ({
  questionId: `0b1f5f0e-7f0c-4b51-9a37-3f4c1d2e5a6${String(index)}`,
  custom: null,
  how: 'answered',
  ...answer,
})

const nine: ReadonlyArray<GivenAnswer> = [
  given(0, {
    question: 'The export writes one file per month today, and the accountant opens each of them by hand. Which format should the export use?',
    selected: ['CSV'],
  }),
  given(1, { question: 'Who may start an export?', selected: ['Owners and accountants'], custom: 'accountants only for the shops they work for' }),
  given(2, {
    question: 'Old invoices have no tax number. What should their row show in that column?',
    selected: ['An empty cell'],
    custom: 'never a dash, our accountant’s import refuses it',
  }),
  given(3, { question: 'Should the export run at night?', selected: [] }),
  given(4, { question: 'How long do we keep a finished export?', selected: ['30 days'] }),
  given(5, { question: 'Which time zone do the dates use?', selected: ['The shop’s own'] }),
  given(6, { question: 'Do we email the person when it is ready?', selected: [], custom: 'Yes, but one mail a day at most' }),
  given(7, { question: 'Should refunds be rows of their own?', selected: ['Yes, with a minus sign'] }),
  given(8, { question: 'Where does the button go?', selected: ['On the invoices page'], how: 'late' }),
]

const text = (value: string) => ({ _tag: 'Text', text: value })
const sent = (answers: ReadonlyArray<GivenAnswer>) => [
  text(QuestionAnswers.text(answers)),
  { _tag: 'Extension', kind: QuestionAnswers.partKind, data: { answers } },
]

const Created = Schema.Struct({ id: Schema.String })
const record = '[data-answers]'

const openThread = (page: Page, threadId: string) =>
  Effect.gen(function* () {
    const here = yield* Effect.sync(() => page.url())
    yield* Effect.promise(() => page.goto(`${here.split('?')[0] ?? here}?thread=${encodeURIComponent(threadId)}`))
    yield* seeAttached(page, '#connection[data-status="connected"]')
    yield* seeVisible(page, record, 30_000)
  })

/** What runs past the record's edge, what is cut in a row nobody can open, the rows a finger cannot press, the answers that do not stand under their question, and whether the record keeps the right side. */
const measured = (page: Page) =>
  Effect.promise(() =>
    page
      .locator(record)
      .first()
      .evaluate(element => {
        const edge = element.getBoundingClientRect()
        const column = element.closest('#messages')?.getBoundingClientRect() ?? edge
        const inside = [...element.querySelectorAll('*')].map(node => ({ node, box: node.getBoundingClientRect() }))
        return {
          past: inside.filter(({ box }) => box.right > edge.right + 1 || box.left < edge.left - 1).map(({ node }) => node.textContent),
          cut: inside
            .filter(({ node }) => node.closest('button') === null && node.scrollHeight > node.clientHeight + 1 && getComputedStyle(node).overflowY === 'hidden')
            .map(({ node }) => node.textContent),
          small: inside.filter(({ node, box }) => node.localName === 'button' && box.height < 44).length,
          beside: [...element.querySelectorAll('[data-part="answer-row"]')]
            .filter(row => {
              const asked = row.querySelector('[data-part="answer-question"]')?.getBoundingClientRect()
              const said = row.querySelector('[data-part="answer-said"]')?.getBoundingClientRect()
              return asked === undefined || said === undefined || said.top < asked.bottom - 1 || Math.abs(said.left - asked.left) > 1
            })
            .map(row => row.textContent),
          leftGap: edge.left - column.left,
          rightGap: column.right - edge.right,
        }
      }),
  )

const earlier = [
  'The export is for the shops that send their invoices to an accountant.',
  'Most of them do it once a month, by hand, from the invoice list.',
  'It should not slow the shop down while it runs.',
  'Ask me before you change the invoice table.',
]

describe('web: the answers a person gave', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draw as one record on the person’s side, at both widths, with no id, for answers sent together, alone and stored as text',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, pageErrors, invoke, paths } = yield* openSession('[]', { artifacts: path.resolve(import.meta.dirname, '..', 'artifacts') })
          yield* fs.makeDirectory(path.join(paths.artifacts, 'answers-record'), { recursive: true })
          const threads: Array<{ readonly name: string; readonly id: string; readonly answers: string }> = []
          for (const { name, answers, messages } of [
            // Words before it, so the pane has somewhere to scroll: a thread that fits its pane cannot hold a row still.
            { name: 'nine', answers: '9', messages: [...earlier.map(line => [text(line)]), sent(nine)] },
            { name: 'one', answers: '1', messages: [sent(nine.slice(2, 3))] },
            { name: 'old', answers: '3', messages: nine.slice(0, 3).map(answer => [text(QuestionAnswers.text([answer]))]) },
          ]) {
            const { id } = Schema.decodeUnknownSync(Created)(yield* invoke('threads.create', { title: `Answers ${name}` }))
            yield* invoke('messages.send', { thread: id, parts: [text('Plan the invoice export, and ask me what you need to know.')] })
            for (const parts of messages) yield* invoke('messages.send', { thread: id, parts })
            threads.push({ name, id, answers })
          }

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            for (const thread of threads) {
              yield* openThread(page, thread.id)
              yield* seeAttached(page, `[data-answers="${thread.answers}"]`)
              const box = yield* measured(page)
              assert.deepStrictEqual(box.past, [], `${viewport.name} ${thread.name}: nothing runs past the record`)
              assert.deepStrictEqual(box.cut, [], `${viewport.name} ${thread.name}: a row that does not open shows all its text`)
              assert.deepStrictEqual(box.beside, [], `${viewport.name} ${thread.name}: each answer stands under its question, on the same edge`)
              if (viewport.touch === true) assert.strictEqual(box.small, 0, `${viewport.name} ${thread.name}: each button takes a finger`)
              else assert.isAbove(box.leftGap, box.rightGap, `${viewport.name} ${thread.name}: the record keeps the person's side`)
              const words = yield* Effect.promise(() => page.locator('#messages').innerText())
              assert.notInclude(words, '0b1f5f0e', `${viewport.name} ${thread.name}: no id is drawn`)
              assert.notInclude(words, '[answer]', `${viewport.name} ${thread.name}: nor the agent's text`)
              yield* paths.shoot(page, `answers-record/${viewport.name}-${thread.name}.png`)
              if (thread.name !== 'nine') continue
              const more = page.locator('[data-part="answers-more"]')
              const rows = page.locator('[data-part="answer-row"]')
              const topOf = (locator: ReturnType<Page['locator']>) =>
                Effect.promise(() =>
                  // As painted: the place is corrected in the frame that draws the change, so a read before it sees what no reader does.
                  locator.evaluate(
                    node =>
                      new Promise<number>(resolve => {
                        requestAnimationFrame(() => requestAnimationFrame(() => resolve(node.getBoundingClientRect().top)))
                      }),
                  ),
                )
              yield* Effect.promise(() => more.scrollIntoViewIfNeeded())
              const fifth = yield* topOf(rows.nth(4))
              yield* Effect.promise(() => more.click())
              yield* Effect.promise(() => rows.nth(8).waitFor())
              assert.closeTo(yield* topOf(rows.nth(4)), fifth, 2, `${viewport.name}: the rest opens below the row being read`)
              yield* Effect.promise(() => more.scrollIntoViewIfNeeded())
              const less = yield* topOf(more)
              yield* Effect.promise(() => more.click())
              yield* Effect.promise(() => rows.nth(8).waitFor({ state: 'detached' }))
              assert.closeTo(yield* topOf(more), less, 2, `${viewport.name}: folded, its row stays under the finger`)
              yield* Effect.promise(() => more.click())
              const long = page.locator('[data-part="answer-row"][aria-expanded]').first()
              yield* Effect.promise(() => long.scrollIntoViewIfNeeded())
              const pressed = yield* topOf(long)
              yield* Effect.promise(() => long.click())
              yield* seeAttached(page, '[data-part="answer-row"][aria-expanded="true"]')
              assert.closeTo(yield* topOf(long), pressed, 2, `${viewport.name}: a question opens where it stands`)
              assert.strictEqual(yield* Effect.promise(() => rows.count()), 9)
              assert.deepStrictEqual((yield* measured(page)).cut, [], `${viewport.name} ${thread.name}, all shown: the same`)
              yield* paths.shoot(page, `answers-record/${viewport.name}-nine-open.png`)
              yield* Effect.promise(() => page.locator('#thread-scroll').evaluate(box => box.scrollTo({ top: 0, behavior: 'instant' })))
              yield* paths.shoot(page, `answers-record/${viewport.name}-nine-end.png`)
            }
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, three threads at four viewports.
      180_000,
    )
  })
})
