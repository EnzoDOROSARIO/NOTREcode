// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'

/**
 * The page's start script paints the theme kept in this browser before the first frame. Red-first: it knew the three
 * built-in names only, so a plugin's theme started in the system's scheme and turned once the server answered.
 */

const root = document.documentElement

/** Runs the script as a page start does, over what this browser kept. */
const start = Effect.fn('theme boot test start')(function* (kept: { readonly theme: unknown; readonly css?: string }) {
  for (const name of ['scheme', 'schemeMode', 'theme']) delete root.dataset[name]
  document.getElementById('notre-theme-contributed')?.remove()
  localStorage.setItem('notrecode.theme', JSON.stringify(kept.theme))
  localStorage.setItem('notrecode.theme.css', kept.css ?? '')
  runs += 1
  yield* Effect.promise(() => import(/* @vite-ignore */ `file://${import.meta.dirname}/../public/theme-boot.js?run=${String(runs)}`))

  return { scheme: root.dataset['scheme'], theme: root.dataset['theme'], css: document.getElementById('notre-theme-contributed')?.textContent }
})
let runs = 0

describe('the page start paints the kept theme', () => {
  it.effect('a built-in theme and a plugin theme with its rules', () =>
    Effect.gen(function* () {
      const css = ':root[data-theme="koi-pond"]{--notre-color-bg:#123}'
      assert.deepStrictEqual(yield* start({ theme: { mode: 'light', name: 'default' }, css }), { scheme: 'light', theme: undefined, css: undefined })
      assert.deepStrictEqual(yield* start({ theme: { mode: 'dark', name: 'koi-pond' }, css }), { scheme: 'dark', theme: 'koi-pond', css })
      // Rules kept for another theme are not this one's.
      assert.deepStrictEqual(yield* start({ theme: { mode: 'light', name: 'dracula' }, css }), { scheme: 'light', theme: 'dracula', css: undefined })
    }),
  )

  it.effect('a kept value that is no theme paints nothing', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* start({ theme: { mode: 'blue', name: 'default' } }), { scheme: undefined, theme: undefined, css: undefined })
      assert.deepStrictEqual(yield* start({ theme: { mode: 'light' } }), { scheme: undefined, theme: undefined, css: undefined })
    }),
  )
})
