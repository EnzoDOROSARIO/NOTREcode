import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { openSession, openStatus, platform, servedSession, type seeText, type seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'

/**
 * A visual review on the real dev app and on the built one: three changes, opened from the thread's own card, looked at
 * and answered one at a time over the whole window, and closed back onto that thread. Before and after switch in one
 * place, what differs is outlined, zoom goes to the pressed place, a reload and a second window lose nothing, and only
 * Send tells the agent. At 1280 and 390 px; `NOTRECODE_SCREENSHOTS=1` writes `artifacts/visual-review/{desktop,phone}-*.png`.
 */

type Page = Parameters<typeof seeText>[0]

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const Created = Schema.Struct({ id: Schema.String })
const Asked = Schema.Struct({ questionId: Schema.String })
const Answered = Schema.Struct({
  status: Schema.String,
  answer: Schema.Struct({ selected: Schema.Array(Schema.String), custom: Schema.NullOr(Schema.String) }),
})

const accounts = [
  ['Work laptop', 'macOS, this machine', 'Connected'],
  ['Home server', 'Linux, 192.168.1.20', 'Offline'],
  ['Phone', 'Paired in March', 'Connected'],
  ['Build machine', 'Linux, 24 cores', 'Connected'],
  ['Studio', 'macOS, shared with two people', 'Connected'],
] as const

/** The machines page as a screenshot of it reads: `gap` is one change, `since` another; `heading` and `from` make another page of it. */
const machinesMock = (input: { readonly gap: number; readonly since: boolean; readonly wide: boolean; readonly heading?: string; readonly from?: number }) =>
  `<body style="margin:0;background:#fff;color:#1c1c1f;font:15px/1.4 system-ui,sans-serif;display:flex">
${input.wide ? `<nav style="width:220px;padding:24px 16px;border-right:1px solid #e4e4e7;min-height:100vh;box-sizing:border-box;color:#52525b">${['Threads', 'Questions', 'Machines', 'Plugins', 'Settings'].map(name => `<p style="margin:0 0 14px${name === 'Machines' ? ';color:#1c1c1f;font-weight:600' : ''}">${name}</p>`).join('')}</nav>` : ''}
<main style="flex:1;padding:24px"><h1 style="margin:0 0 4px;font-size:20px">${input.heading ?? 'Machines'}</h1><p style="margin:0 0 16px;color:#666">Where your agents run.</p>
${accounts
  .slice(input.from ?? 0)
  .map(
    ([name, about, state]) =>
      `<div style="display:flex;justify-content:space-between;align-items:center;padding:${input.gap}px 0;border-top:1px solid #ddd"><span>${name}<br><small style="color:#666">${about}</small></span><span style="color:#666">${state === 'Offline' && input.since ? '<b style="color:#a13d00">Offline since 09:12</b>' : state}</span></div>`,
  )
  .join('')}</main></body>`

const wide = { width: 1280, height: 800 }
const tall = { width: 390, height: 844 }

const pictureOf = (page: Page, html: string, size: { readonly width: number; readonly height: number }) =>
  Effect.promise(async () => {
    const browser = page.context().browser()
    if (browser === null) throw new Error('the session has no browser to draw the pictures with')
    const tab = await browser.newPage({ viewport: size })
    await tab.setContent(html)
    const bytes = await tab.screenshot()
    await tab.close()

    return bytes.toString('base64')
  })

const Marked = Schema.Struct({
  review: Schema.Struct({ changes: Schema.Array(Schema.Struct({ mark: Schema.NullOr(Schema.Struct({ words: Schema.String })) })) }),
})

/** What the web test helpers need around them. */
type PageServices = Effect.Services<ReturnType<typeof seeVisible>>

/** One operation as the owner, answered as the server's JSON text. */
type Invoke = (operation: string, input: Schema.Json) => Effect.Effect<string, never, never>

/** The whole review as a person does it, on whichever app serves `page`. */
const walk = Effect.fn('visual review walk')(function* (options: {
  readonly page: Page
  readonly viewport: Viewport
  readonly invoke: Invoke
  /** A second window of the same person. */
  readonly another: Effect.Effect<Page, unknown, Scope.Scope | PageServices>
  readonly shoot: (name: string) => Effect.Effect<void, unknown, PageServices>
}) {
  const { page, viewport, shoot } = options
  const call = <S extends Schema.Codec<unknown, unknown>>(operation: string, input: Schema.Json, answer: S) =>
    Effect.flatMap(options.invoke(operation, input), body => Schema.decodeUnknownEffect(Schema.fromJsonString(answer))(body))
  const store = (name: string, mock: Omit<Parameters<typeof machinesMock>[0], 'wide'>, size: typeof wide) =>
    Effect.flatMap(pictureOf(page, machinesMock({ ...mock, wide: size === wide }), size), base64 =>
      call('artifacts.put', { base64, name: `${name}.png` }, Created),
    )

  const before = yield* store('before', { gap: 16, since: false }, wide)
  const since = yield* store('since', { gap: 16, since: true }, wide)
  const phoneBefore = yield* store('phone-before', { gap: 18, since: true }, tall)
  const phoneAfter = yield* store('phone-after', { gap: 9, since: true }, tall)
  const added = yield* store('added', { gap: 9, since: true }, wide)
  const thread = yield* call('threads.create', { title: 'Machines page' }, Created)
  const asked = yield* call(
    'questions.ask',
    {
      threadId: thread.id,
      questions: [
        {
          question: 'Is the new Machines page good?',
          review: {
            changes: [
              { title: 'An offline machine says since when', note: 'It said only “Offline” before.', before: before.id, after: since.id },
              { title: 'Rows are closer together on a phone', note: 'All five machines fit with room to spare.', before: phoneBefore.id, after: phoneAfter.id },
              { title: 'The tighter list on a wide window', after: added.id },
            ],
          },
        },
      ],
    },
    Asked,
  )

  const review = `[data-visual-review="${asked.questionId}"]`
  // A dialog draws in the page's top layer, outside the element that names the review.
  const part = (tab: Page, selector: string) => tab.locator(selector)
  const says = (tab: Page, selector: string, text: string | RegExp) =>
    Effect.promise(() => part(tab, selector).filter({ hasText: text }).first().waitFor({ state: 'visible', timeout: 15_000 }))
  const shown = (tab: Page, side: string) => part(tab, `[data-review-side="${side}"][data-shown="true"]`)
  const sees = (tab: Page, side: string) => Effect.promise(() => shown(tab, side).waitFor({ state: 'visible', timeout: 15_000 }))
  const box = (tab: Page, side: string) => Effect.promise(() => shown(tab, side).boundingBox())
  const press = (tab: Page, selector: string) => Effect.promise(() => (viewport.touch === true ? part(tab, selector).tap() : part(tab, selector).click()))

  // As a person does: the thread by its link, Status above its composer, then Look on the review's row.
  yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?thread=${encodeURIComponent(thread.id)}`))
  const look = `[data-question-look="${asked.questionId}"]`
  yield* openStatus(page, '', look)
  yield* Effect.promise(() => page.locator(look).first().click())
  yield* Effect.promise(() => page.locator(review).waitFor({ state: 'attached', timeout: 20_000 }))
  // The pictures are fetched after the review opens: the shot is the review as the person reads it, not the wait for it.
  yield* Effect.promise(() =>
    page.waitForFunction(
      () => {
        const pictures = [...document.querySelectorAll<HTMLImageElement>('[data-review-stage] img')]
        return pictures.length > 0 && pictures.every(picture => picture.complete && picture.naturalWidth > 0)
      },
      undefined,
      { timeout: 20_000 },
    ),
  )
  yield* shoot('00-look')
  // Over the thread it was opened from, not in a panel: the card draws it, and the whole window is its room wherever the
  // card sits (the docked stack above the composer here).
  assert.strictEqual(yield* Effect.promise(() => page.locator('[data-questions-panel]').count()), 0, 'Look opens no panel')
  assert.strictEqual(
    yield* Effect.sync(() => new URL(page.url()).searchParams.get('p.agent-loop.review')),
    asked.questionId,
    'the address names the review a reload or Back comes back to',
  )
  const covers = yield* Effect.promise(() =>
    page.locator('[data-review-viewport]').evaluate(box => {
      const at = box.getBoundingClientRect()
      return at.left <= 0 && at.top <= 0 && at.right >= innerWidth - 1 && at.bottom >= innerHeight - 1
    }),
  )
  assert.isTrue(covers, 'the review covers the window, though its card sits in a column')
  yield* says(page, '[data-review-title]', 'An offline machine says since when')
  yield* sees(page, 'after')
  yield* Effect.promise(() => page.locator('[data-review-area]').first().waitFor({ state: 'visible', timeout: 10_000 }))
  assert.strictEqual(yield* Effect.promise(() => page.locator('[data-review-area]').count()), 1, 'only the changed words are outlined')
  const fitted = yield* box(page, 'after')
  assert.isAtMost(fitted?.width ?? 9_999, viewport.width, 'the picture opens whole')
  if (viewport === phone) assert.isAtLeast(fitted?.width ?? 0, viewport.width - 2, 'as wide as the phone')
  const clear = yield* Effect.promise(() =>
    page.locator('[data-review-answer="good"]').evaluate(button => {
      const at = button.getBoundingClientRect()
      return { free: button.contains(document.elementFromPoint(at.x + at.width / 2, at.bottom - 2)), height: at.height }
    }),
  )
  assert.isTrue(clear.free, 'nothing covers the answers')
  if (viewport === phone) assert.isAtLeast(clear.height, 44, 'a finger’s height')
  if (viewport === phone) yield* Effect.promise(() => page.locator('[data-review-close-up="after"]').waitFor({ state: 'visible', timeout: 10_000 }))
  if (viewport === phone) {
    const whole = yield* Effect.promise(() =>
      page.locator('[data-review-close-up-area]').evaluate(area => {
        const at = area.getBoundingClientRect()
        const frame = area.closest('[data-review-close-up]')?.getBoundingClientRect()
        return frame !== undefined && at.left >= frame.left && at.right <= frame.right && at.top >= frame.top && at.bottom <= frame.bottom
      }),
    )
    assert.isTrue(whole, 'the changed words are whole at their real size')
  }
  // The list's small pictures arrive after the large one.
  if (viewport === desktop)
    yield* Effect.promise(() =>
      page.waitForFunction(
        () => {
          const small = [...document.querySelectorAll<HTMLImageElement>('[data-review-item] img')]
          return small.length === 3 && small.every(image => image.complete && image.naturalWidth > 0)
        },
        undefined,
        { timeout: 15_000 },
      ),
    )
  yield* shoot('01-after')

  if (viewport === desktop) yield* Effect.promise(() => page.keyboard.press('ArrowLeft'))
  else yield* press(page, '[data-review-show="before"]')
  yield* sees(page, 'before')
  assert.deepStrictEqual(yield* box(page, 'before'), fitted, 'the same place and size, so only the change moves')
  yield* shoot('02-before')
  if (viewport === desktop) yield* Effect.promise(() => page.keyboard.press('ArrowRight'))
  else yield* press(page, '[data-review-show="after"]')

  yield* press(page, '[data-review-zoom]')
  yield* Effect.promise(() => page.locator('[data-review-picture][data-zoomed="true"]').waitFor({ state: 'visible', timeout: 10_000 }))
  assert.isAtLeast((yield* box(page, 'after'))?.width ?? 0, wide.width, 'zoomed, it is at least its real size')
  // The pictures scroll there once they are drawn at the new size, a frame after the size itself.
  yield* Effect.promise(() =>
    page.waitForFunction(
      () => {
        const area = document.querySelector('[data-review-area]')
        const at = area?.getBoundingClientRect()
        const stage = area?.closest('[data-review-stage]')?.getBoundingClientRect()
        return at && stage && at.left >= stage.left && at.right <= stage.right && at.top >= stage.top && at.bottom <= stage.bottom
      },
      undefined,
      { timeout: 10_000 },
    ),
  )
  yield* shoot('03-zoom')
  yield* press(page, '[data-review-zoom]')

  yield* press(page, '[data-review-answer="good"]')
  yield* says(page, '[data-review-title]', 'Rows are closer together on a phone')
  yield* sees(page, 'after')
  if (viewport === desktop) yield* sees(page, 'before')
  yield* shoot('04-next')
  yield* press(page, '[data-review-answer="change"]')
  yield* Effect.promise(() => page.locator('[data-review-words]').waitFor({ state: 'visible', timeout: 10_000 }))
  yield* Effect.promise(() => page.locator('[data-review-words]:focus').waitFor({ state: 'visible', timeout: 10_000 }))
  yield* Effect.promise(() => page.keyboard.type('Keep a little more room'))
  yield* shoot('05-change')
  yield* press(page, '[data-review-done]')
  yield* says(page, '[data-review-title]', 'The tighter list on a wide window')

  // Half way, the page is reloaded: it comes back on the thread, every answer is kept, and Look opens the review again.
  const stored = Effect.map(call('questions.get', { id: asked.questionId }, Marked), question =>
    question.review.changes.map(change => change.mark?.words ?? null),
  )
  yield* Effect.promise(() => page.reload())
  yield* Effect.promise(() => page.locator(review).waitFor({ state: 'detached', timeout: 15_000 }))
  yield* openStatus(page, '', look)
  yield* Effect.promise(() => page.locator(look).first().click())
  // It opens where the answers left it: the one change still without one.
  yield* says(page, '[data-review-title]', 'The tighter list on a wide window')
  // Words the reload caught on their way are saved by the page that opens; it drops its own copy once the server has them.
  yield* Effect.promise(() =>
    page.waitForFunction(() => Object.keys(localStorage).every(name => !name.startsWith('notrecode.visual-review.unsaved.')), undefined, { timeout: 10_000 }),
  )
  assert.deepStrictEqual(yield* stored, ['', 'Keep a little more room', null], 'every answer is kept as it is given')
  if (viewport === phone) {
    yield* press(page, '[data-review-list]')
    yield* says(page, '[data-review-item="1"] [data-review-item-words]', 'Keep a little more room')
    yield* shoot('06-list')
    yield* press(page, '[data-review-item="1"]')
  } else {
    yield* says(page, '[data-review-item="1"] [data-review-item-words]', 'Keep a little more room')
    yield* press(page, '[data-review-item="1"]')
  }
  yield* says(page, '[data-review-title]', 'Rows are closer together on a phone')
  assert.strictEqual(yield* Effect.promise(() => page.locator('[data-review-words]').inputValue()), 'Keep a little more room')

  yield* press(page, '[data-review-send]')
  yield* says(page, '[data-review-notice]', '1 change has no answer yet')
  yield* says(page, '[data-review-title]', 'The tighter list on a wide window')

  if (viewport === desktop) {
    // A second window of the same review answers the first change another way; this one, still showing "Good", never writes over it.
    const other = yield* options.another
    yield* Effect.promise(() => other.goto(`${new URL(page.url()).origin}/?thread=${encodeURIComponent(thread.id)}`))
    yield* openStatus(other, '', look)
    yield* Effect.promise(() => other.locator(look).first().click())
    yield* says(other, '[data-review-title]', 'The tighter list on a wide window')
    yield* press(other, '[data-review-item="0"]')
    yield* press(other, '[data-review-answer="change"]')
    yield* Effect.promise(() => other.locator('[data-review-words]:focus').waitFor({ state: 'visible', timeout: 10_000 }))
    yield* Effect.promise(() => other.keyboard.type('Say the day too'))
    yield* press(other, '[data-review-done]')
    yield* says(page, '[data-review-item="0"]', 'Change this')
    assert.deepStrictEqual(yield* stored, ['Say the day too', 'Keep a little more room', null], 'both windows’ answers are kept')
    yield* Effect.promise(() => other.close())
  }

  yield* press(page, '[data-review-answer="good"]')
  if (viewport === phone) yield* says(page, '[data-review-answered]', '3 answered')
  yield* shoot('06-ready')
  // The other window's answer may reach the server after this one last read the question: the review refuses that send
  // rather than write over it, shows the saved answers, and the same press sends them.
  yield* Effect.promise(async () => {
    const sent = page.locator('[data-review-sent]')
    const refused = page.locator('[data-review-notice]', { hasText: 'Not sent' })
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await page.locator('[data-review-send]').click({ timeout: 10_000 }).catch(() => undefined)
      const first = await Promise.race([
        sent.waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'sent' as const, () => 'again' as const),
        refused.waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'refused' as const, () => 'again' as const),
      ])
      if (first === 'sent') return
      // The window reads the question again before the next press: the refusal clears with that read.
      if (first === 'refused') await refused.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => undefined)
    }
    throw new Error('the review was refused every time')
  })
  yield* says(page, '[data-review-sent]', 'Review sent')
  yield* shoot('07-sent')

  // Done: the last screen goes back to the thread, and the focus lands where the person writes next — the card's Look is
  // gone now that everything is answered.
  yield* Effect.promise(() => page.getByRole('button', { name: 'Close', exact: true }).click())
  yield* Effect.promise(() => page.locator(review).waitFor({ state: 'detached', timeout: 15_000 }))
  yield* shoot('10-thread')
  assert.strictEqual(yield* Effect.promise(() => page.locator('[data-questions-panel]').count()), 0, 'the thread is what is left')
  assert.strictEqual(yield* Effect.sync(() => new URL(page.url()).searchParams.get('p.agent-loop.review')), null, 'the address no longer names it')
  if (viewport === phone) {
    // A phone keeps its keyboard shut, as the shell's own focus moves do: no caret in the message box, and its bottom bar
    // stays where the person left it (it steps aside while a field in the thread holds the caret).
    yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.id !== 'message-draft', undefined, { timeout: 15_000 }))
    yield* Effect.promise(() => page.locator('#phone-nav').waitFor({ state: 'visible', timeout: 15_000 }))
  } else {
    yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.id === 'message-draft', undefined, { timeout: 15_000 }))
  }

  const answered = yield* call('questions.get', { id: asked.questionId }, Answered)
  const words = '2. Rows are closer together on a phone: Keep a little more room'
  assert.deepStrictEqual(answered, {
    status: 'answered',
    answer: { selected: ['Change this'], custom: viewport === desktop ? `1. An offline machine says since when: Say the day too\n${words}` : words },
  })

  // Many changes in one sitting: what is answered, what is to change and what is left read at a glance.
  const subjects = ['Machines', 'Machine details', 'Pairing', 'Machine picker', 'Empty list', 'Search', 'Settings'] as const
  const pictures = yield* Effect.forEach(
    subjects,
    (heading, index) => {
      const page = { heading, from: index % 2 }
      return Effect.all({
        before: store(`${heading}-before`, { ...page, gap: 16, since: false }, wide),
        after: store(`${heading}-after`, { ...page, gap: 16, since: true }, wide),
        phoneBefore: store(`${heading}-phone-before`, { ...page, gap: 18, since: true }, tall),
        phoneAfter: store(`${heading}-phone-after`, { ...page, gap: 9, since: true }, tall),
      })
    },
    { concurrency: 4 },
  )
  const many = yield* call(
    'questions.ask',
    {
      threadId: thread.id,
      questions: [
        {
          question: 'Is the new Machines area good?',
          review: {
            changes: subjects.flatMap((subject, index) => [
              {
                title: `${subject}, wide window`,
                note: 'An offline machine says since when.',
                before: pictures[index]?.before.id ?? '',
                after: pictures[index]?.after.id ?? '',
              },
              {
                title: `${subject}, phone`,
                note: 'Rows are closer together.',
                before: pictures[index]?.phoneBefore.id ?? '',
                after: pictures[index]?.phoneAfter.id ?? '',
              },
            ]),
          },
        },
      ],
    },
    Asked,
  )
  // The next one waiting in the same thread opens in the same window: its own Look, on the same card.
  const manyLook = `[data-question-look="${many.questionId}"]`
  yield* openStatus(page, '', manyLook)
  yield* Effect.promise(() => page.locator(manyLook).first().click())
  yield* Effect.promise(() => page.locator(`[data-visual-review="${many.questionId}"]`).waitFor({ state: 'attached', timeout: 15_000 }))
  yield* says(page, '[data-review-title]', 'Machines, wide window')
  // A reload comes back on the thread, not on a window nobody opened: the answers are the review's own, as given.
  yield* Effect.promise(() => page.reload())
  yield* Effect.promise(() => page.locator(`[data-visual-review="${many.questionId}"]`).waitFor({ state: 'detached', timeout: 15_000 }))
  yield* openStatus(page, '', manyLook)
  yield* Effect.promise(() => page.locator(manyLook).first().waitFor({ state: 'visible', timeout: 15_000 }))
  yield* Effect.promise(() => page.locator(manyLook).first().click())
  yield* says(page, '[data-review-title]', 'Machines, wide window')
  for (const [index, verdict] of (['good', 'good', 'change', 'good', 'good'] as const).entries()) {
    yield* says(page, '[data-review-title]', `${subjects[Math.floor(index / 2)] ?? ''}, ${index % 2 === 0 ? 'wide window' : 'phone'}`)
    yield* press(page, `[data-review-answer="${verdict}"]`)
    if (verdict === 'change') yield* press(page, '[data-review-done]')
  }
  yield* says(page, '[data-review-title]', 'Pairing, phone')
  yield* sees(page, 'after')
  yield* shoot('08-many')
  if (viewport === phone) {
    yield* press(page, '[data-review-list]')
    yield* says(page, '[data-review-item="13"]', 'Not answered')
    yield* shoot('09-many-list')
  }
  // Left halfway: Close comes back to the thread too, on the Look of the review that still waits, where it was left.
  const place = yield* Effect.promise(() => page.locator('[data-part="thread-scroll"]').first().evaluate(node => node.scrollTop))
  yield* press(page, '[aria-label="Close, and go on later"]')
  yield* Effect.promise(() => page.locator(`[data-visual-review="${many.questionId}"]`).waitFor({ state: 'detached', timeout: 15_000 }))
  yield* Effect.promise(() => page.waitForFunction(id => document.activeElement?.getAttribute('data-question-look') === id, many.questionId, { timeout: 15_000 }))
  yield* Effect.promise(() =>
    page.waitForFunction(
      top => Math.abs((document.querySelector<HTMLElement>('[data-part="thread-scroll"]')?.scrollTop ?? -1) - top) < 1,
      place,
      { timeout: 15_000 },
    ),
  )
  yield* shoot('11-halfway')
})

describe('web: a visual review', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of [desktop, phone])
      it.effect(
        `shows before and after in place and takes the answer at ${viewport.width} px`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors, paths } = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname })
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            yield* fs.makeDirectory(path.join(paths.artifacts, 'visual-review'), { recursive: true })
            const page = yield* open(viewport)
            const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
            const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
            assert.isNotNull(server, 'the page carries its transport URL')
            assert.isNotNull(token, 'the page carries its token')
            yield* walk({
              page,
              viewport,
              invoke: (operation, input) => Effect.orDie(invokeOperation({ server, token, operation, input })),
              another: open(desktop),
              shoot: name => paths.shoot(page, `visual-review/${viewport.name}-${name}.png`),
            })
            assert.deepStrictEqual(pageErrors, [])
          }).pipe(Effect.scoped),
        // A dev server, its page and a Chromium context: the claims are about size and place, which only a browser has.
        180_000,
      )

    it.effect(
      'does the same on the built app',
      () =>
        Effect.gen(function* () {
          const { call, loginLink, open, pageErrors } = yield* servedSession({ mintedOwner: true })
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport, viewport.name)
            const link = yield* loginLink('owner')
            yield* Effect.promise(() => page.goto(link))
            yield* Effect.promise(() => page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 60_000 }))
            yield* walk({
              page,
              viewport,
              invoke: (operation, input) => call('owner', operation, input),
              another: Effect.promise(() => page.context().newPage()),
              shoot: () => Effect.void,
            })
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // A whole web build, a real `notre serve` and two Chromium contexts.
      300_000,
    )
  })
})
