import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, maoCli, openSession, platform, press, seeText, type Viewport } from './dev-session.ts'

/**
 * Owner round 11 (r11-img1): the composer showed `@thread:f10d4d36-… @skill:… @agent:… @file:…` as raw text. Each
 * picked reference is now DSH's chip — a thread's title, a skill's name, an agent's name on its tile, a file's basename
 * with its folder muted — while the field keeps the tokens the agent reads. Backspace takes a chip whole and Undo puts it
 * back, the chips come back with the draft after a reload, and the sent message draws the same chips (a thread chip
 * opens that thread). `MAOCODE_SCREENSHOTS=1` writes `artifacts/mention-chips/*-{desktop,phone}.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const answer = { text: ['Read them all.'] }
const script = JSON.stringify([answer])

const field = '#message-draft'
const menu = '#mentions'
const chips = '[data-part="composer-chips"]'

const draft = (page: Page) => Effect.promise(() => page.locator(field).inputValue())

/** Types `query` after what the field holds, waits for the row of `kind` showing `label`, and takes it with Enter. */
const pick = (page: Page, input: { readonly query: string; readonly kind: string; readonly label: string }) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator(field).pressSequentially(input.query, { delay: 15 }))
    // A list still answering an earlier draft takes no key: Enter would send. Wait for the list that answers this one.
    yield* Effect.promise(() =>
      page.locator(`${menu}[aria-busy="false"] [data-mention="${input.kind}"][data-active="true"]`, { hasText: input.label }).waitFor({ timeout: 15_000 }),
    )
    yield* press(page, field, 'Enter')
    yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 10_000 }))
  })

/** The chips a container draws: their kind and state. */
const chipsIn = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.locator(`${selector} [data-mention-chip]`).evaluateAll(found =>
      found.map(node => ({
        kind: node.getAttribute('data-mention-chip'),
        state: node.getAttribute('data-state'),
      })),
    ),
  )

const Created = Schema.Struct({ id: Schema.String })

describe('web: picked @ references are chips', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'picks a thread, a skill, an agent and a file as chips; Backspace and Undo; a reload; the sent message draws the same chips',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          // One session per viewport: a page restores the layout the last one left (its dock tabs), and a phone shows one pane.
          yield* Effect.forEach(
            viewports,
            viewport =>
              Effect.gen(function* () {
                // A plain project folder (no VCS, so no Jujutsu pane takes a phone's one pane) with a file deep enough to show a folder.
                const project = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-chips-project-' })
                yield* fs.makeDirectory(path.join(project, 'apps', 'web', 'src', 'web', 'views'), { recursive: true })
                yield* fs.writeFileString(path.join(project, 'apps', 'web', 'src', 'web', 'views', 'mention-chips.ts'), 'export {}\n')
                yield* fs.writeFileString(path.join(project, 'README.md'), '# chips\n')
                const { open, home, paths, pageErrors } = yield* openSession(script, { devArgs: ['--project', project] })
                const skill = path.join(home, 'skills', 'release-notes')
                yield* fs.makeDirectory(skill, { recursive: true })
                yield* fs.writeFileString(
                  path.join(skill, 'SKILL.md'),
                  '---\nname: release-notes\ndescription: Write release notes by area.\n---\nGroup by area.\n',
                )
                // No version control pane: on a phone the dock's view can take the one pane while the person types.
                yield* maoCli(home, ['plugins', 'disable', 'workspace'])
                const other = Schema.decodeUnknownSync(Schema.fromJsonString(Created))(yield* maoCli(home, ['threads', 'new', 'Fix the login flow', '--json']))
                // The person's own thread in that project, opened by its address: a phone's New thread page turning into the thread's
                // tab is the shell's, not what this proves.
                const mine = Schema.decodeUnknownSync(Schema.fromJsonString(Created))(
                  yield* maoCli(home, ['threads', 'new', `Chips on the ${viewport.name}`, '--project', project, '--json']),
                )
                const page = yield* open(viewport)
                yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?thread=${mine.id}`))
                yield* Effect.promise(() => page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 15_000 }))
                yield* Effect.promise(() => page.locator(field).waitFor({ timeout: 15_000 }))
                const shoot = (name: string) => paths.shoot(page, `mention-chips/${name}-${viewport.name}.png`)

                yield* fill(page, field, 'compare ')
                yield* pick(page, { query: '@t:login', kind: 'thread', label: 'Fix the login flow' })
                yield* Effect.promise(() => page.locator(field).pressSequentially('with ', { delay: 15 }))
                yield* pick(page, { query: '@skill:release', kind: 'skill', label: 'release-notes' })
                yield* pick(page, { query: '@agent:', kind: 'agent', label: '' })
                yield* pick(page, { query: '@f:mention-chips.ts', kind: 'file', label: 'mention-chips.ts' })

                // The field keeps the wire format; the mirror over it shows four chips, each saying what it names.
                const value = yield* draft(page)
                assert.match(
                  value,
                  new RegExp(`^compare @thread:${other.id} with @skill:release-notes @agent:[-\\w.]+ @file:[\\w./-]*mention-chips\\.ts $`, 'u'),
                )
                yield* Effect.promise(() => page.locator(`${chips} [data-mention-chip="thread"][data-state="known"]`).waitFor({ timeout: 10_000 }))
                const drawn = yield* chipsIn(page, chips)
                assert.deepStrictEqual(
                  drawn.map(chip => chip.kind),
                  ['thread', 'skill', 'agent', 'file'],
                )
                assert.isTrue(
                  drawn.every(chip => chip.state === 'known'),
                  `every chip resolved: ${JSON.stringify(drawn)}`,
                )
                yield* seeText(page, `${chips} [data-mention-chip="thread"]`, 'Fix the login flow')
                // The room the thread's token leaves after its title holds its short id.
                yield* seeText(page, `${chips} [data-mention-chip="thread"]`, other.id.slice(0, 8))
                yield* seeText(page, `${chips} [data-mention-chip="file"]`, 'mention-chips.ts')
                assert.strictEqual(yield* Effect.promise(() => page.locator(field).getAttribute('data-chips')), 'true')
                // The raw tokens are not what the person sees: the field's own text is transparent over its chips.
                assert.strictEqual(yield* Effect.promise(() => page.locator(field).evaluate(node => getComputedStyle(node).color)), 'rgba(0, 0, 0, 0)')
                yield* shoot('01-composer')
                yield* paths.shoot(page, `follow-ups/01-thread-chip-${viewport.name}.png`)

                // Backspace at the end takes the file chip and the space after it, whole; Undo puts it back.
                yield* press(page, field, 'Backspace')
                assert.match(yield* draft(page), /@agent:[-\w.]+ $/u)
                assert.notInclude(yield* draft(page), '@file:')
                yield* press(page, field, 'ControlOrMeta+z')
                assert.strictEqual(yield* draft(page), value, 'Undo restores the chip')

                // The draft and its chips survive a reload (by the thread's address: the page's own address names the dock's view).
                yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?thread=${mine.id}`))
                yield* Effect.promise(() =>
                  page.waitForFunction(
                    ([selector, expected]) => document.querySelector<HTMLTextAreaElement>(selector)?.value === expected,
                    [field, value] as const,
                    {
                      timeout: 15_000,
                    },
                  ),
                )
                yield* Effect.promise(() => page.locator(`${chips} [data-mention-chip="thread"][data-state="known"]`).waitFor({ timeout: 10_000 }))
                assert.strictEqual((yield* chipsIn(page, chips)).length, 4, 'the chips come back with the draft')

                // Sent: the message draws the same chips, and the field is empty again.
                yield* press(page, field, 'Enter')
                const sent = '#messages [data-turn="user"]'
                yield* Effect.promise(() =>
                  page.locator(`${sent} [data-mention-chip="thread"][data-state="known"]`, { hasText: 'Fix the login flow' }).waitFor({ timeout: 15_000 }),
                )
                assert.deepStrictEqual(
                  (yield* chipsIn(page, sent)).map(chip => chip.kind),
                  ['thread', 'skill', 'agent', 'file'],
                )
                yield* seeText(page, '#messages', 'Read them all.')
                // The skill's reminder to the agent is one quiet closed row, not its <system-reminder> text.
                const updated = '#messages [data-part="context-updated"]'
                yield* seeText(page, updated, 'skill release-notes')
                assert.notInclude(yield* Effect.promise(() => page.locator('#messages').innerText()), 'system-reminder')
                yield* shoot('02-sent')
                yield* Effect.promise(() => page.locator(updated).click())
                yield* Effect.promise(() => page.locator('#messages [data-part="context-updated-body"]:not([hidden])').waitFor({ timeout: 10_000 }))
                yield* paths.shoot(page, `follow-ups/02-context-updated-${viewport.name}.png`)

                // A thread chip opens the thread it names.
                yield* Effect.promise(() => page.locator(`${sent} [data-mention-chip="thread"]`).last().click())
                yield* Effect.promise(() => page.waitForFunction(id => new URL(location.href).searchParams.get('thread') === id, other.id, { timeout: 10_000 }))
                yield* Effect.promise(() => page.close())
                assert.deepStrictEqual(pageErrors, [])
              }).pipe(Effect.scoped),
            { discard: true },
          )
        }),
      // Justified: a dev process and Chromium per viewport, two scripted turns and a reload each.
      180_000,
    )
  })
})
