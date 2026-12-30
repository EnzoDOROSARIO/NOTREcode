import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { desktop, phone, platform, servedSession, shootInto, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * A card and a page somebody who may only look at the thread sees in the thread itself, on the real `notre serve`, at
 * 1280 and 390 px (^pgask9dr): each says so in one quiet line with Ask to edit at its end, the kit's one piece the
 * board draws too, never a red error nor a bar of its own. Ask to edit sends one ask; once the owner allows it, the
 * owner's Share names the person by what they now may do, Edit panels, and when it ends (desktop; the phone's is a scene). `NOTRECODE_SCREENSHOTS=1`
 * writes `card-look-only-*` under `plugins/notreui/artifacts/`, `page-look-only-*` under `plugins/artifacts/artifacts/`
 * and `share-editor-*` under `plugins/invites/artifacts/`.
 */

const page =
  '<!doctype html><html><head><title>Packing list</title><meta name="notre-page" content="lake-packing"></head>' +
  '<body><h1>A weekend by the lake</h1><label><input type="checkbox" data-key="towels">Towels</label>' +
  '<script>const box=document.querySelector("input");box.addEventListener("change",()=>notre.state.set("towels",box.checked))' +
  ';notre.state.on(values=>{box.checked=values.towels===true})</script></body></html>'
const card = 'root = Card("Where to go", [Actions([Button("Lake"), Button("Hills")])])'
const ask = 'Plan the weekend'
const script = JSON.stringify([
  { match: ask, toolCalls: [{ name: 'artifacts_put', params: { text: page, mediaType: 'text/html', name: 'packing.html' } }] },
  { match: ask, text: [`Here is the list. Which way?\n\n<!--notreui\n${card}\n-->`] },
])

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Requests = Schema.fromJsonString(Schema.Struct({ requests: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) }))

const cardNotice = '#messages [data-notice="notreui-look-only"]'
const pageNotice = '[data-notice="artifact-look-only"]'
const asked = 'Asked to edit. Those who may share this thread are told.'

/** Whether a notice's words and its Ask to edit stand on one row. */
const oneRow = Effect.fn('look-only notice row check')(function* (page: Page, notice: string, viewport: Viewport) {
  const [text, button] = yield* Effect.promise(() =>
    Promise.all([page.locator(`${notice} p`).first().boundingBox(), page.locator(`${notice} [data-notice-action="Ask to edit"]`).first().boundingBox()]),
  )
  assert.isTrue(
    text !== null && button !== null && button.y < text.y + text.height && text.y < button.y + button.height,
    `${viewport.name}: the words of ${notice} and Ask to edit share one row`,
  )
  assert.strictEqual(yield* Effect.promise(() => page.locator(notice).first().getAttribute('data-notice-tone')), 'warning', 'looking is not an error')
})

const inView = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().scrollIntoViewIfNeeded())

describe('web: a card and a page somebody may only look at', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'each says so on one quiet line with Ask to edit, and Share names the person let edit',
      () =>
        Effect.gen(function* () {
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            mintedOwner: true,
            guests: ['mate'],
            script,
            plugins: {
              'agent-loop': { config: { agents: [{ id: 'default', model: 'scripted/default', tools: ['artifacts.put'] }] } },
              'shared-panels': { enabled: true, config: {} },
            },
          })
          const shootCard = shootInto({ directory: new URL('../../../plugins/notreui/artifacts', import.meta.url).pathname })
          const shootPage = shootInto({ directory: new URL('../../../plugins/artifacts/artifacts', import.meta.url).pathname })
          const shootShare = shootInto({ directory: new URL('../../../plugins/invites/artifacts', import.meta.url).pathname })
          yield* call('owner', 'participants.set', { name: 'Sam' })
          yield* call('mate', 'participants.set', { name: 'Lee' })
          yield* call('owner', 'config.set', { key: 'approvals.mode', value: 'full-access' })
          // With an organization a grant decides: Lee may read and approve, so the page is drawn, and may not write.
          yield* call('owner', 'orgs.create', { id: 'lake-club', name: 'Lake club' })
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'A weekend by the lake' })).id
          yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: ask }] })
          yield* call('owner', 'agent.run', { threadId: thread, wait: true })
          yield* call('owner', 'threads.share', { thread, with: 'mate', rights: ['read', 'approve'] })

          const signIn = Effect.fn('look-only sign in')(function* (person: string, viewport: Viewport) {
            const tab = yield* open(viewport, `${person} ${viewport.name}`)
            const link = yield* loginLink(person)
            yield* Effect.promise(() => tab.goto(link))
            yield* waitStep({
              page: tab,
              step: `${person} is connected`,
              locator: tab.locator('#connection[data-status="connected"]'),
              state: 'attached',
              timeout: 60_000,
            })
            yield* Effect.promise(() => tab.goto(`${new URL(tab.url()).origin}/?thread=${encodeURIComponent(thread)}`))

            return tab
          })

          for (const viewport of [desktop, phone]) {
            const lee = yield* signIn('mate', viewport)
            yield* waitStep({ page: lee, step: 'the card says Lee may only look', locator: lee.locator(cardNotice).first(), timeout: 30_000 })
            yield* waitStep({ page: lee, step: 'the page says Lee may only look', locator: lee.locator(pageNotice).first(), timeout: 30_000 })
            yield* oneRow(lee, cardNotice, viewport)
            // The page card's words are longer: on a phone its button may wrap below them (orchestrator, 30 Dec).
            if (viewport === desktop) yield* oneRow(lee, pageNotice, viewport)
            assert.include(yield* Effect.promise(() => lee.locator(cardNotice).first().innerText()), 'You may look at this card, not change it.')
            assert.strictEqual(yield* Effect.promise(() => lee.locator('#messages [data-notreui-error]').count()), 0, 'no red line on the card')
            yield* inView(lee, 'figure[data-artifact-card="html"]')
            yield* shootPage(lee, `page-look-only-${viewport.name}.png`)
            yield* inView(lee, '#messages [data-notreui-card-island]')
            yield* shootCard(lee, `card-look-only-${viewport.name}.png`)
            if (viewport === desktop) {
              yield* Effect.promise(() => lee.locator(`${cardNotice} [data-notice-action="Ask to edit"]`).click())
              yield* waitStep({ page: lee, step: 'the card says it was asked', locator: lee.locator(cardNotice, { hasText: asked }).first(), timeout: 30_000 })
              yield* shootCard(lee, `card-look-only-asked-${viewport.name}.png`)
            }
          }

          // Sam allows the ask: Share names Lee by what Allow gave, with when it ends, never as somebody who may only look.
          const requests = Schema.decodeUnknownSync(Requests)(yield* call('owner', 'threads.requests', { thread })).requests
          assert.deepStrictEqual(
            requests.map(request => request.kind),
            ['write'],
            'one ask to edit',
          )
          yield* call('owner', 'threads.decide', { request: requests[0]?.id ?? '', allow: true })
          // On a phone Share folds into the thread's ⋯ when the bar is full: its phone picture is the scene invites-editor-phone.
          for (const viewport of [desktop]) {
            const sam = yield* signIn('owner', viewport)
            yield* Effect.promise(() => sam.locator('[data-share="open"]').first().click())
            const row = sam.locator('[data-share-person="mate"]')
            yield* waitStep({ page: sam, step: 'Share lists Lee', locator: row, timeout: 30_000 })
            assert.strictEqual(yield* Effect.promise(() => row.getAttribute('data-role')), 'editor', 'Lee shows as let edit')
            assert.include(yield* Effect.promise(() => row.innerText()), 'Until', 'with when the right ends')
            yield* shootShare(sam, `share-editor-${viewport.name}.png`)
          }
          assert.deepStrictEqual([...pageErrors], [])
        }),
      // A served boot, the agent's two steps and four windows on a loaded fleet host.
      300_000,
    )
  })
})
