import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { measureWeb, webBudgets } from '../src/bundle-size.ts'

/** The settings panels whose update and view load with their own chunk (`Bundle.lazy`), not with the page. */
const lazyBodies = ['plugin-manager-body', 'config-body', 'plugins-body', 'usage-body', 'budgets-body', 'onboarding-body']

describe('web bundle budget', () => {
  it.effect(
    'the page loads under its gzip budgets, without the settings bodies, the pairing page or XState',
    () =>
      Effect.gen(function* () {
        const measured = yield* measureWeb()
        const initialModules = measured.chunks.filter(chunk => chunk.initial).flatMap(chunk => chunk.modules.map(module => module.id))
        for (const body of lazyBodies) {
          assert.isTrue(
            measured.chunks.some(chunk => chunk.isDynamicEntry && chunk.fileName.includes(`/${body}-`)),
            `${body} has no lazy chunk: keep the bundle's update and view behind Bundle.lazy`,
          )
          assert.notInclude(initialModules.join('\n'), `/views/${body}.ts`, `${body} is loaded with the page`)
        }
        assert.deepStrictEqual(
          initialModules.filter(id => id.endsWith('/web/pair.ts') || id.includes('/node_modules/xstate/') || id.includes('/relay/src/client.ts')),
          [],
          'the pairing page, the relay client and XState load only when used',
        )
        // WebMCP: the page pays only the feature check; the bridge and the MCP-B polyfill (with its MCP SDK) are lazy. The
        // shell actions the palette and WebMCP share (`shell-actions.ts`) are a chunk fetched after boot.
        assert.deepStrictEqual(
          initialModules.filter(
            id =>
              /\/web\/(page-agent|page-actions|shell-actions)\.ts$/u.test(id) ||
              id.includes('/plugins/webmcp/src/bridge.ts') ||
              /\/node_modules\/(@mcp-b|@modelcontextprotocol|zod)\//u.test(id),
          ),
          [],
          'the WebMCP bridge and its polyfill load only in a browser that uses them',
        )
        // WB7 cuts (plans/17): the palette's form and render code, the Settings and board contracts, and the shared-draft
        // editor with Yjs load on first open, not with the page.
        assert.deepStrictEqual(
          initialModules.filter(
            id =>
              /\/views\/(palette-tools-body|draft-body|draft-sync)\.ts$/u.test(id) ||
              /\/plugins\/(mcp\/src\/(render|schema-fields)|plugin-manager\/src\/contracts|config\/src\/contracts|backlog\/src\/contracts|drafts\/src\/contracts)\.ts$/u.test(
                id,
              ) ||
              /\/node_modules\/(yjs|lib0)\//u.test(id),
          ),
          [],
          'code loaded on first open is in the first load',
        )
        // Effect UI: a vendor group takes every match and would pull the lazy-only islands into the initial load.
        assert.deepStrictEqual(
          initialModules.filter(id => /\/node_modules\/@effect\/ui(-kit)?\//u.test(id)),
          [],
          'Effect UI loads only with a lazy island until the shell moves (plans/30-effect-ui.md)',
        )
        // The thread header draws the wake button before any wake exists, so its contract (`wake.me`, `triggers.list`,
        // `triggers.disable`) loads with the menu's first call: eager, it was 1 707 B gz of the entry (65 235 → 63 528).
        assert.deepStrictEqual(
          initialModules.filter(id => id.endsWith('/plugins/triggers/src/contracts.ts')),
          [],
          'the wake contract loads with the first call, not with the page',
        )
        const sizes = `entry ${measured.entryGzipBytes} B gz, initial ${measured.initialGzipBytes} B gz (run \`node apps/web/src/bundle-size.ts\` for the largest modules)`
        assert.isAtMost(measured.entryGzipBytes, webBudgets.entryGzipBytes, `entry chunk over its budget: ${sizes}`)
        assert.isAtMost(measured.initialGzipBytes, webBudgets.initialGzipBytes, `initial chunks over their budget: ${sizes}`)
      }),
    // A real Vite production build of the whole UI; ~3 s on an M-series laptop, so the 2 s default is too tight.
    30_000,
  )
})
