import { Effect, Path } from 'effect'
import type { Page } from '@playwright/test'
import { Link, type Scheme } from '../sandbox/model.ts'

/**
 * A scene capture (`plans/sandbox.md` §5B): one PNG per declared scene, at the viewport and scheme its declaration names,
 * named after the scene's stable id — `scene-<id>-<viewport>-<scheme>.png` — so a feature reference, a docs page and the
 * picture on disk all say the same thing. The writer is the app's own (`screenshot-write.ts`): a capture under the pixel
 * threshold leaves the committed PNG alone, so a refresh run is not a diff.
 *
 * A capture is evidence, not a build output: only `MAOCODE_SCREENSHOTS=1` writes, and a normal run proves the picture
 * frames the real island (the scene is ready when its own state is drawn) without touching a file.
 */

/** Whether this run rewrites the committed captures (golden rule 9): a test run must not churn them. */
export const capturing = globalThis.process?.env.MAOCODE_SCREENSHOTS === '1'

/** The viewport a capture is taken at: a phone scene is 390 × 844, every other 1280 × 800. */
export const captureViewport = (width: '1280' | '390') => (width === '390' ? { width: 390, height: 844 } : { width: 1280, height: 800 })

/** The scheme a capture records: one canonical scheme per viewport, dark, so a pair never differs by a theme. */
export const captureScheme: Scheme = 'dark'

/** Where a scene's capture lives: `apps/web/artifacts`, next to the app's other pictures. */
export const captureFile = (options: { readonly root: string; readonly scene: string; readonly viewport: '1280' | '390'; readonly scheme: Scheme }) =>
  Effect.map(Path.Path, path => path.join(options.root, 'artifacts', `scene-${options.scene}-${options.viewport}-${options.scheme}.png`))

/** The link a capture loads for one scene: the same deep link a person copies, at the capture's viewport and scheme. */
export const captureLink = (scene: string, viewport: '1280' | '390') => Link.deepLink({ scene, viewport, scheme: captureScheme })

/**
 * Waits until the scene's own state is drawn: the loading scene is ready as it reads, every other scene as it answers.
 *
 * A loading scene is a scene whose read never settles, so what it has to show is the island mounted with nothing to
 * draw yet — the frame's own `data-scene-mount` (`sandbox/mount.ts`), which every plugin's island sets once it mounted.
 * A spinner is one way for a view to say it is waiting (Health draws one), never a rule the viewer can rely on.
 */
export const sceneReady = (page: Page, scene: { readonly state: string }) =>
  Effect.promise(async () => {
    const frame = page.locator('#scene-frame')
    await frame.waitFor({ state: 'attached', timeout: 0 })
    if (scene.state === 'loading') {
      await page.locator('#scene-frame[data-scene-mount="mounted"]').waitFor({ state: 'attached', timeout: 0 })
      return
    }
    await frame.locator('*').first().waitFor({ state: 'attached', timeout: 0 })
  })
