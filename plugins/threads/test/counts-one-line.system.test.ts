import { assert, describe, it } from '@effect/vitest'
import { openSession, platform, seeAttached, type Viewport } from '@notrecode/web-plugin/testing'
import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * A turn's running line — the collapsed calls head (`Running while [ -d … · 3 done · 1 failed`) — keeps its counts on
 * one line and gives the command text the ellipsis instead: at 390 px `1 failed` broke letter by letter into a column of
 * its own, and at 1280 px it took two lines (2026-12-28, `.tmp/real-claude-stop/2026-12-28/phone-2-one-stopped.webp`
 * and `desktop-2-one-stopped.webp`; mail b8b9da46, plan line `^cnt9wrap`).
 *
 * A scripted turn makes quick calls that answer, one that fails (a background job nobody started) and one command held
 * open, so the head is drawn with a done count and a failed one. Both pages are opened before the send, so each draws
 * the same calls group live; both pictures are taken before anything is measured, so a red at one width still brings the
 * other width's picture and numbers. Pictures under `plugins/threads/artifacts/counts-one-line/`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const title = 'Counts'
const Created = Schema.Struct({ id: Schema.String })

type Page = Parameters<typeof seeAttached>[0]
type Measured = {
  readonly head: string | null
  readonly counts: ReadonlyArray<{ readonly text: string; readonly lines: number }>
  readonly page: number
  readonly scrolled: ReadonlyArray<number>
}

/** The counts of a running calls head, each with the number of text lines it takes, and what scrolls sideways. */
const countsOf = (page: Page) =>
  Effect.promise((): Promise<Measured> =>
    page.evaluate(() => {
      const head = document.querySelector('[data-part="calls-head"][data-status="running"]')
      const spans =
        head === null ? [] : [...head.querySelectorAll('span')].filter(element => /^\d+ (done|failed|refused)$/u.test((element.textContent ?? '').trim()))
      const lines = (element: Element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        return [...range.getClientRects()].filter(rect => rect.width > 1).length
      }
      const sideways = (element: Element) => element.scrollWidth - element.clientWidth
      return {
        head: head?.textContent ?? null,
        counts: spans.map(element => ({ text: (element.textContent ?? '').trim(), lines: lines(element) })),
        page: sideways(document.documentElement),
        scrolled: [...document.querySelectorAll('#thread-scroll, #messages, [data-part="calls-head"]')].map(sideways),
      }
    }),
  )

describe('web: a turn’s running line keeps its counts on one line', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the counts take one line at 390 and at 1280 px, and the row does not scroll sideways',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-counts-one-line-' })
          const gate = path.join(gates, 'open')
          yield* Effect.addFinalizer(() => Effect.ignore(fs.writeFileString(gate, '')))
          const script = JSON.stringify([
            {
              match: title,
              toolCalls: [
                { name: 'shell_run', params: { command: 'true' } },
                { name: 'shell_run', params: { command: 'true' } },
                { name: 'shell_run', params: { command: 'true' } },
                { name: 'shell_output', params: { jobId: 'no-job-of-this-thread' } },
                { name: 'shell_run', params: { command: `while [ ! -e ${gate} ]; do sleep 0.05; done` } },
              ],
            },
          ])
          const { openAt, paths, pageErrors, invoke } = yield* openSession(script, {
            page: 'vite',
            server: 'own',
            devArgs: ['--project', project],
            artifacts: path.join(project, 'artifacts'),
          })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run', 'shell.output'] }] })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          const { id: thread } = Schema.decodeUnknownSync(Created)(yield* invoke('threads.create', { title, project }))
          // One message with no turn behind it: the thread holds something, so both pages open on its composer.
          yield* invoke('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Before the turn' }] })
          const address = `/?panel=p1&view=thread&thread=${thread}`
          const pages = new Map<string, Page>()
          for (const viewport of viewports) {
            const page = yield* openAt(viewport, address)
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* seeAttached(page, `[data-thread-panel="${thread}"] #message-draft`)
            pages.set(viewport.name, page)
          }
          const desktop = pages.get('desktop')
          if (desktop === undefined) return yield* Effect.die('no desktop page')
          // Both pages were open first: the turn that runs now is drawn live by each of them.
          yield* Effect.promise(() => desktop.locator(`[data-thread-panel="${thread}"] #message-draft`).fill(title))
          yield* Effect.promise(() => desktop.locator(`[data-thread-panel="${thread}"] #message-draft`).press('Enter'))
          for (const page of pages.values()) {
            yield* Effect.promise(() => page.locator('[data-part="calls-head"][data-status="running"]', { hasText: 'failed' }).waitFor({ timeout: 120_000 }))
          }
          // Every picture before any measure: a red at one width still brings the other's picture and numbers.
          for (const [name, page] of pages) yield* paths.shoot(page, `counts-one-line/${name}.webp`)
          const measured = new Map<string, Measured>()
          for (const [name, page] of pages) measured.set(name, yield* countsOf(page))
          for (const [name, saw] of measured) {
            const where = `${name} (${JSON.stringify(saw)})`
            assert.isAbove(saw.counts.length, 1, `the head draws a done count and a failed one at ${where}`)
            assert.isNotEmpty(
              saw.counts.filter(count => count.text.endsWith('failed')),
              `one count is the failed call at ${where}`,
            )
            assert.deepStrictEqual(
              saw.counts.filter(count => count.lines !== 1),
              [],
              `every count takes one line at ${where}`,
            )
            assert.isAtMost(saw.page, 0, `the page does not scroll sideways at ${where}`)
            assert.deepStrictEqual(saw.scrolled, [0, 0, 0], `the row fits at ${where}`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      300_000,
    )
  })
})
