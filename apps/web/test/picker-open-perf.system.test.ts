import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { notreCli, onCalls, onFrames, openSession, platform, seeAttached, seeGone, stubCli, type Viewport } from '@notrecode/web-testing'

/**
 * Opening the composer's model picker never freezes the page (owner round 13, r13-img4). A Playwright trace of the
 * open with 304 rows found no long task past 58 ms even at a 6× CPU slowdown; what read as a freeze was every open
 * wiping the catalog and showing an empty "Loading…" list until `agents.list { includeModels }` had asked each CLI
 * profile again. This keeps the behaviour: 300 models open and the keys and pointer move through them, a reopened
 * picker lists the last catalog at once instead of the empty list, and a reload on a busy host draws the kept catalog
 * while the catalog read is held back. The long-task claim (none over 200 ms) is `verification/bench/picker-open/`.
 */

const desktop: Viewport = { name: 'desktop', width: 1440, height: 900 }

interface HoldPlan {
  hold: boolean
  readonly held: Array<() => void>
  onHeld: () => void
}

const catalogOperations = ['agents.list', 'models.list', 'accounts.list'] as const

const invokeId = (message: string | Buffer, operation: string) => {
  if (typeof message !== 'string' || !message.includes(`"operation":"${operation}"`)) return undefined
  return /"id":"([^"]+)"/u.exec(message)?.[1]
}

const catalogInvokeId = (message: string | Buffer) => {
  for (const operation of catalogOperations) {
    const id = invokeId(message, operation)
    if (id !== undefined) return id
  }
  return undefined
}

/** Holds the server's answers to the catalog reads back while `plan.hold` is on, as a busy host delays them. */
const holdCatalog = (page: Page, plan: HoldPlan) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      ws => {
        if (ws.protocols().includes('vite-hmr')) {
          ws.connectToServer()
          return
        }
        const server = ws.connectToServer()
        const watched = new Set<string>()
        onCalls(ws, message => {
          const id = plan.hold ? catalogInvokeId(message) : undefined
          if (id !== undefined) watched.add(id)
          server.send(message)
        })
        onFrames(server, message => {
          const held = typeof message === 'string' ? [...watched].find(id => message.includes(`"id":"${id}"`)) : undefined
          if (held === undefined) {
            ws.send(message)
            return
          }
          watched.delete(held)
          plan.held.push(() => ws.send(message))
          plan.onHeld()
        })
      },
    ),
  )

describe('web: opening the model picker', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens 300 models, a reopen lists the last catalog at once, and a busy-host reload shows the kept rows while the read is held',
      () =>
        Effect.gen(function* () {
          const { open, home, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          // A Copilot profile whose configured catalog lists 300 ids: no CLI runs, the rows come from the setting. The
          // configured binary is a stub, so the picker lists Copilot as installed on a host that has none.
          const models = Array.from({ length: 300 }, (_, index) => `model-${String(index).padStart(3, '0')}`)
          yield* notreCli(home, ['config', 'set', 'ai-accounts.enabled', 'true'])
          yield* notreCli(home, ['config', 'set', 'agent-runtimes.enabled', 'true'])
          yield* notreCli(home, ['config', 'set', 'ai-accounts.cli', JSON.stringify({ copilot: { binary: yield* stubCli('copilot'), models } })])
          yield* notreCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'copilot-1', kind: 'copilot' })])
          const page = yield* open(desktop)

          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* seeAttached(page, '#model-picker')
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-299"]').waitFor({ state: 'attached', timeout: 30_000 }))
          for (let step = 0; step < 10; step += 1) yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
          for (let index = 0; index < 10; index += 1) yield* Effect.promise(() => page.locator('#picker-list [data-value]').nth(index).hover())
          yield* paths.shoot(page, 'accounts-r13/picker-300-models-desktop.png')

          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeGone(page, '#model-picker')
          // From the reopen on: did the empty list ever show?
          yield* Effect.promise(() =>
            page.evaluate(() => {
              new MutationObserver(() => {
                if (document.querySelector('#picker-empty') !== null) document.body.dataset['emptyShown'] = 'true'
              }).observe(document.body, { subtree: true, childList: true })
            }),
          )
          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-299"]').waitFor({ state: 'attached', timeout: 30_000 }))
          assert.isUndefined(
            yield* Effect.promise(() => page.evaluate(() => document.body.dataset['emptyShown'])),
            'a reopen shows the last rows, never an empty Loading list',
          )

          let arrived: (() => void) | undefined
          const heldArrived = new Promise<void>(resolve => {
            arrived = resolve
          })
          const heldPlan: HoldPlan = { hold: false, held: [], onHeld: () => arrived?.() }
          yield* holdCatalog(page, heldPlan)
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 30_000 }))
          yield* Effect.promise(() => page.locator('#model-chip').waitFor({ state: 'attached', timeout: 30_000 }))
          yield* Effect.promise(() =>
            page.evaluate(() => {
              new MutationObserver(() => {
                if (document.querySelector('#picker-empty') !== null) document.body.dataset['emptyShown'] = 'true'
              }).observe(document.body, { subtree: true, childList: true })
            }),
          )
          heldPlan.hold = true
          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-299"]').waitFor({ state: 'attached', timeout: 5_000 }))
          assert.isUndefined(
            yield* Effect.promise(() => page.evaluate(() => document.body.dataset['emptyShown'])),
            'the kept rows draw while the busy host holds the catalog read',
          )
          yield* Effect.promise(() => heldArrived)
          assert.isAbove(heldPlan.held.length, 0, 'the catalog read was answered, then held')
          heldPlan.hold = false
          for (const release of heldPlan.held.splice(0)) release()
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeGone(page, '#model-picker')
          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-299"]').waitFor({ state: 'attached', timeout: 30_000 }))
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and four CLI config writes.
      120_000,
    )
  })
})
