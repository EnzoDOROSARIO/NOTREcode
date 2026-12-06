// @vitest-environment happy-dom
import { afterEach, assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { themeCatalog } from '@maocode/themes'
import { defineThemeDecoration } from '@maocode/web-plugin/theme-decoration'
import { Effect } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import { paintTheme } from '../src/web/theme-painter.ts'
import type { WebTheme } from '../src/web/theme.ts'

/**
 * Whether a theme's picture moves (owner round 37: Koi Pond showed a still picture because `web.theme.motion` was off
 * unless set, while DSH animates a backdrop by default). Picking an animated theme is the opt-in: it moves unless the
 * person turned Motion off or the system asks for reduced motion.
 */

const drawn: Array<{ readonly moving: boolean; readonly frameRate: number | undefined }> = []
const recorder = defineThemeDecoration(options => {
  drawn.push({ moving: options.moving, frameRate: options.frameRate })
  return () => undefined
})
const decorations = () => Promise.resolve({ themeDecorations: { '@maocode/themes/theme/koi-pond': () => Promise.resolve({ default: recorder }) } })

const paint = (theme: WebTheme) =>
  Effect.gen(function* () {
    const scene = yield* SceneKernel.make({
      scene: 'themes',
      fixtures: [{ operation: uiContributions.id, reply: { ok: true, output: JSON.parse(JSON.stringify(themeCatalog)) } }],
    })
    yield* Effect.provideService(paintTheme({ theme, current: () => true, decorations }), KernelClient, KernelClient.of(scene.client))
    return drawn.at(-1)
  })

/** happy-dom's own browser settings, which its `matchMedia` reads (`prefers-reduced-motion`). */
declare global {
  var happyDOM: { readonly settings: { readonly device: { prefersReducedMotion: string } } }
}

const reduceMotion = (value: 'reduce' | 'no-preference') => {
  globalThis.happyDOM.settings.device.prefersReducedMotion = value
}

afterEach(() => {
  drawn.length = 0
  reduceMotion('no-preference')
})

describe('An animated theme', () => {
  it.effect('moves once picked, with no Motion choice saved', () =>
    Effect.gen(function* () {
      const shown = yield* paint({ mode: 'light', name: 'koi-pond' })
      assert.strictEqual(shown?.moving, true)
    }),
  )

  it.effect('holds still when the person turned Motion off', () =>
    Effect.gen(function* () {
      const shown = yield* paint({ mode: 'dark', name: 'koi-pond', motion: false })
      assert.strictEqual(shown?.moving, false)
    }),
  )

  it.effect('holds still when the system asks for reduced motion', () =>
    Effect.gen(function* () {
      reduceMotion('reduce')
      const shown = yield* paint({ mode: 'light', name: 'koi-pond', motion: true })
      assert.strictEqual(shown?.moving, false)
    }),
  )
})
