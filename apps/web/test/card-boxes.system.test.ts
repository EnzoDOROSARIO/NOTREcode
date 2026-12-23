import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'
import { desktop, fill, notreCli, openSession, phone, platform, press, seeText, shootInto } from '@notrecode/web-testing'
import { areTouchTargets, boxOf, clickOn, door, makeProject, openThreadId, seeFirst, showThread } from './fixtures/boxes.ts'

/**
 * The sizes and places of a thread's cards whose content is checked in the test process (`checks-card`, `question-card`,
 * `workflow-card` and `pinned-step`): only a real browser lays them out. On a desk a check's output and a workflow row
 * stay inside the column. On a phone every control named below is a 44 px target, nothing scrolls sideways, and the
 * plan's step has its chip. The panels' boxes are in `panel-boxes`, so two workers can share them.
 *
 * Screenshots of the phone's chip under `plugins/agent-plan/artifacts/pinned-step/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const report = [
  ' FAIL  src/cart/pricing.test.ts > applyCoupon > applies a coupon only once',
  `AssertionError: ${'expected 840 to be 420, '.repeat(12)}`,
  '',
].join('\n')

/** One check whose output is wider than any column. */
const checks = [{ id: 'test', label: 'Tests', command: 'sh', args: ['-c', 'printf "%s" "$1"; exit 1', 'sh', report] }]

const choices = (question: string, ...labels: ReadonlyArray<string>) => ({
  question,
  options: labels.map(label => ({ label, preview: `<p id="v">${label}</p>` })),
  allowCustom: true,
})

const script = JSON.stringify([
  { match: 'Run the checks', toolCalls: [{ name: 'checks_run', params: {} }] },
  { match: 'Run the checks', text: ['The tests fail.'] },
  {
    match: 'Ask me',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [choices('Which database?', 'SQLite', 'Postgres'), choices('Which runtime?', 'Node', 'Bun'), choices('Which cache?', 'Memory', 'Redis')],
        },
      },
    ],
  },
  { match: 'Ask me', text: ['Noted.'] },
  ...Array.from({ length: 6 }, () => ({ text: ['done'] })),
])

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/** How far the conversation or the page reaches past its width. */
const staysInside = (page: Page, what: string) =>
  Effect.gen(function* () {
    const past = yield* Effect.promise(() =>
      page.evaluate(() => {
        const root = document.documentElement
        const messages = document.querySelector('#messages')
        return Math.max(root.scrollWidth - root.clientWidth, messages === null ? 0 : messages.scrollWidth - messages.clientWidth)
      }),
    )
    assert.isAtMost(past, 1, `${what} scrolls nothing sideways`)
  })

const showChecks = (page: Page, thread: string) =>
  Effect.gen(function* () {
    yield* showThread(page, thread)
    yield* seeFirst(page, '[data-part="tool-head"]')
    yield* clickOn(page, '[data-part="tool-head"]')
    yield* seeFirst(page, '[data-checks-output="test"]')
  })

const workflowRow = '[data-workflow] button[aria-label^="Open thread: navigation"]'

/** A transcript whose turn ran a workflow of two steps, one failed. */
const workflowThread = (member: string) => {
  const at = Date.UTC(2026, 11, 12, 14, 0)
  const human = { id: 'local', kind: 'human', installation: null }
  const agent = { id: 'agent', kind: 'agent', installation: null }
  const steps = [
    { id: 'navigation', state: 'done', thread: member, answer: 'All links work.', reason: null },
    { id: 'mobile-layout', state: 'failed', thread: member, answer: null, reason: 'Inspect the mobile layout thread.' },
  ]
  const message = { thread: 'review', onBehalfOf: null }
  return {
    format: 'notrecode.threads.export',
    version: 1,
    exportedAt: at + 2000,
    thread: {
      id: 'review',
      title: 'Release checks',
      project: null,
      createdBy: human,
      createdAt: at,
      updatedAt: at + 2000,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
    messages: [
      { ...message, id: 'q', seq: 1, parts: [{ _tag: 'Text', text: 'Check the release.' }], author: human, correlationId: 'q', at },
      {
        ...message,
        id: 'a',
        seq: 2,
        author: agent,
        correlationId: 'a',
        at: at + 1000,
        parts: [
          {
            _tag: 'ToolCall',
            tool: 'workflows.run',
            callId: 'checks',
            input: { steps: steps.map(step => ({ id: step.id, prompt: `Release checks: review ${step.id}` })) },
          },
          { _tag: 'ToolResult', callId: 'checks', output: { steps }, isError: false },
          { _tag: 'Text', text: 'The mobile check failed.' },
        ],
      },
    ],
  }
}

describe('web: the boxes of cards checked in process', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'cards stay inside their column, and on a phone their controls are 44 px targets',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = yield* makeProject
          const { open, home, pageErrors } = yield* openSession(script, {
            devArgs: ['--project', project],
            env: { NOTRECODE_WEB_ENABLE: 'project-checks' },
          })
          yield* notreCli(home, ['config', 'set', 'project-checks.checks', JSON.stringify(checks)])
          yield* notreCli(home, ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools: ['checks.run', 'questions.ask'] }])])

          const page = yield* open(desktop)
          const call = yield* door(page)
          const created = (operation: string, input: Schema.Json) =>
            call(operation, input).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Created)),
              Effect.map(answer => answer.id),
            )

          // Two turns: one leaves a failed check, the other waits on three questions.
          yield* fill(page, '#message-draft', 'Run the checks')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'The tests fail.')
          const checked = yield* openThreadId(page)
          yield* clickOn(page, '#sidebar-new-thread')
          yield* seeText(page, '[data-wb-center] [role="tab"][aria-selected="true"]', 'New thread')
          yield* fill(page, '#message-draft:visible', 'Ask me first')
          yield* press(page, '#message-draft:visible', 'Enter')
          yield* seeFirst(page, '[data-question="open"]')
          const asking = yield* openThreadId(page)
          assert.notStrictEqual(asking, checked)
          yield* Effect.promise(() => page.frameLocator('[data-question] [aria-label="Choices"] iframe').first().locator('#v').waitFor({ timeout: 10_000 }))

          yield* showChecks(page, checked)
          yield* staysInside(page, 'a check’s output')

          const member = yield* created('threads.create', { title: 'Review navigation' })
          const workflow = yield* created('threads.import', { document: workflowThread(member), asNew: true })
          yield* showThread(page, workflow)
          const wide = yield* boxOf(page, workflowRow)
          assert.isAtLeast(wide.height, 28, 'a step’s button is 28 px high on a desk')
          assert.isAtMost(wide.x + wide.width, desktop.width, 'and ends inside the window')

          const planned = yield* created('threads.create', { title: 'Plan proof' })
          yield* call('todos.write', {
            threadId: planned,
            todos: [
              { content: 'Read the rounding bug', status: 'completed' },
              { content: 'Fix the rounding bug', status: 'in_progress' },
              { content: 'Prove it', status: 'pending' },
            ],
          })

          const small = yield* open(phone)
          yield* showChecks(small, checked)
          yield* staysInside(small, 'a check’s output')
          yield* areTouchTargets(small, '[data-check-toggle]')
          yield* areTouchTargets(small, '[data-checks-action]')

          yield* showThread(small, asking)
          yield* seeFirst(small, '[data-question="open"]')
          // Two choices and a skip for each question at least.
          yield* areTouchTargets(small, '[data-question] button', 9)

          yield* showThread(small, workflow)
          const row = yield* boxOf(small, workflowRow)
          assert.isAtLeast(row.height, 32, 'a step’s button is 32 px high on a phone')
          assert.isAtMost(row.x + row.width, phone.width, 'and ends inside the screen')
          const title = yield* boxOf(small, '[data-workflow] :text-is("Release checks: review navigation")')
          const status = yield* boxOf(small, '[data-workflow] :text-is("Failed 1 of 2")')
          assert.isAbove(status.y, title.y + title.height, 'a phone puts the outcome under the title')

          // No column beside the conversation on a phone, so the step's chip is there without folding one.
          yield* showThread(small, planned)
          const chip = '[data-agent-plan="pinned"] button'
          yield* seeText(small, chip, 'Fix the rounding bug')
          yield* areTouchTargets(small, chip)
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', '..', '..', 'plugins', 'agent-plan', 'artifacts', 'pinned-step') })
          yield* shoot(small, 'phone-light-01-chip.png')
          yield* clickOn(small, chip)
          yield* areTouchTargets(small, 'ol[aria-label="Plan steps"] li', 3)
          yield* staysInside(small, 'the open plan')
          yield* shoot(small, 'phone-light-02-steps.png')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Four cards at two sizes in one real browser session, with two turns.
      180_000,
    )
  })
})
