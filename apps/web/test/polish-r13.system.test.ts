import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { Created, panelsOf, stateOf } from './all-kinds-session.ts'
import { openSession, platform, seeVisible, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

/**
 * The polish round the owner approved on 2026-12-04 (R13-N), one case per item, on the real dev app. Screenshots under
 * `apps/web/artifacts/polish-r13/` with `MAOCODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const artifacts = (paths: { readonly artifacts: string }) =>
  Effect.flatMap(FileSystem.FileSystem, fs => fs.makeDirectory(`${paths.artifacts}/polish-r13`, { recursive: true }))

/** Where each cell of one tool row is drawn, relative to the others. */
const toolCells = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.locator(selector).evaluate(row =>
      [...row.querySelectorAll(':scope > [role="cell"]')].map(cell => {
        const box = cell.getBoundingClientRect()
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right }
      }),
    ),
  )

describe('web: R13-N polish', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the agent toolkit docked in a sidebar stacks each tool row: the chips under the name, the description under them',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), { browserArgs: webmcpBrowser })
          yield* artifacts(paths)
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            const { call, request } = yield* pairedTools(page, viewport)
            const threadId = Schema.decodeUnknownSync(Created)((yield* request('threads.create', { title: 'Toolkit' })).body).id
            const opened = yield* call('page.layout.open', { kind: 'agent-toolkit', params: { threadId }, to: { _tag: 'Dock', side: 'right', index: 0 } })
            const panel = panelsOf(stateOf(opened)).find(candidate => candidate.kind === 'agent-toolkit')
            assert.isDefined(panel)
            yield* call('page.layout.activate', { panel: panel?.id ?? '' })
            const row = `[data-wb-body="${panel?.id ?? ''}"] [data-toolkit-tool="demo_write"]`
            yield* seeVisible(page, row, 30_000)
            const [name, source, description] = yield* toolCells(page, row)
            assert.isDefined(name)
            assert.isDefined(source)
            assert.isDefined(description)
            assert.isAtLeast(source?.top ?? 0, (name?.bottom ?? 0) - 1, `${viewport.name}: the chips sit under the name, not beside it`)
            assert.isAtLeast(description?.top ?? 0, (source?.bottom ?? 0) - 1, `${viewport.name}: the description sits under the chips`)
            yield* paths.shoot(page, `polish-r13/toolkit-docked-${viewport.name}.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then opens the panel at two viewports.
      240_000,
    )
  })
})
