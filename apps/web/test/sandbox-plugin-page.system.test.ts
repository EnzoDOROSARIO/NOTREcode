import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Console, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { sandboxIndex } from '../sandbox/serve.ts'

/**
 * One sandbox page per plugin (`plans/sandbox.md` §4.5, §5B): `?plugin=<id>` narrows the viewer to that plugin — its
 * scenes, the features its `features.json` declares with the proofs and screenshots each one names — and a phone page
 * crops to the scene's own island instead of the list above it, so a capture of the page is a capture of the island.
 *
 * The features are the plugin's own file, served by the standalone viewer (`apps/web/sandbox/main.ts`) and never bundled:
 * the page fetches it, so a feature list stays one JSON file and no production chunk holds it.
 */

/** What a feature list must hold for the page to list, decoded here rather than read through the viewer's own decoder. */
const FeaturesFile = Schema.Struct({
  plugin: Schema.String,
  features: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      proof: Schema.Array(Schema.Struct({ kind: Schema.String, desktop: Schema.optionalKey(Schema.String), phone: Schema.optionalKey(Schema.String) })),
    }),
  ),
})

/** Where the viewer built and printed its address: the line `sandbox/main.ts` writes once it serves. */
const ready = 'ui scenes viewer: '

/**
 * The standalone viewer in a child process, as `node --run sandbox` starts it: one build, one loopback port, killed with
 * the test's scope like every other process this suite starts.
 */
const serveViewer = Effect.gen(function* () {
  const path = yield* Path.Path
  const child = yield* ChildProcess.make(process.execPath, ['sandbox/main.ts'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    extendEnv: true,
  })
  yield* child.stderr.pipe(Stream.decodeText, Stream.runForEach(Console.error), Effect.forkScoped)
  const line = yield* child.stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.filter(candidate => candidate.startsWith(ready)),
    Stream.runHead,
  )
  if (Option.isNone(line)) return yield* Effect.die(new Error(`the viewer exited with ${yield* child.exitCode} before it served a page`))

  return line.value.slice(ready.length).trim()
})

/** One page at a viewport, with the page errors it reported: a viewer that throws is a broken page, not a slow one. */
interface OpenedPage {
  readonly page: Page
  readonly errors: ReadonlyArray<string>
}

const openPage = (
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  url: string,
  viewport: { readonly width: number; readonly height: number },
): Effect.Effect<OpenedPage> =>
  Effect.promise(async () => {
    const errors: Array<string> = []
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce', colorScheme: 'dark' })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url)
    return { page, errors }
  })

const attributes = (page: Page, selector: string, name: string) =>
  Effect.promise(() => page.locator(selector).evaluateAll((nodes, attribute) => nodes.map(node => node.getAttribute(attribute) ?? ''), name))

const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().innerText())

describe('the per-plugin sandbox page', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'lists the plugin a ?plugin= link names: its scenes, its declared features with their proofs, and their screenshots',
      () =>
        Effect.gen(function* () {
          const url = yield* serveViewer
          const index = yield* sandboxIndex()
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const declared = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(FeaturesFile))(
            yield* fs.readFileString(path.resolve(import.meta.dirname, '../../../plugins/backlog/features.json')),
          )
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          const { page, errors } = yield* Effect.acquireRelease(
            openPage(browser, `${url}/?plugin=backlog`, { width: 1280, height: 800 }),
            (opened: OpenedPage) => Effect.promise(() => opened.page.close()),
          )
          // The feature list arrives with one fetch: the page says so until it lands, and a viewer that serves no list
          // leaves the panel saying which file it could not read.
          const listed = yield* Effect.promise(() =>
            page
              .locator('#scene-features [data-feature]')
              .first()
              .waitFor({ timeout: 15_000 })
              .then(
                () => true,
                () => false,
              ),
          )
          assert.isTrue(listed, 'the plugin page lists its features: the standalone viewer serves the plugin features.json')

          // The scenes: the plugin's own, and no other plugin's.
          const backlog = index.find(entry => entry.scenes.plugin === 'backlog')
          assert.isDefined(backlog, 'plugins/backlog/ui/scenes.ts declares scenes')
          assert.deepStrictEqual(
            (yield* attributes(page, '[data-scene-id]', 'data-scene-id')).toSorted(),
            backlog.scenes.scenes.map(scene => scene.id).toSorted(),
          )

          // The features: one row per declared feature, in declaration order.
          assert.deepStrictEqual(
            yield* attributes(page, '[data-feature]', 'data-feature'),
            declared.features.map(feature => feature.id),
          )
          assert.include(yield* text(page, '#scene-plugin-title'), 'backlog')

          // Every proof of every feature, and the screenshots they name.
          const proofs = declared.features.flatMap(feature => feature.proof)
          const screenshots = proofs.filter(proof => proof.kind === 'screenshot')
          assert.lengthOf(yield* attributes(page, '[data-proof]', 'data-proof'), proofs.length)
          assert.deepStrictEqual(
            yield* attributes(page, '[data-screenshot]', 'data-screenshot'),
            screenshots.flatMap(proof => (proof.phone === undefined ? [proof.desktop ?? ''] : [proof.desktop ?? '', proof.phone])),
          )
          assert.include(yield* text(page, '#scene-features'), 'backlog-desktop-01-board.png')
          assert.deepStrictEqual(errors, [])
        }),
      120_000,
    )

    it.effect(
      'a phone page crops to the island: the frame’s bounds are the island’s on every edge, so a picture of the frame is a picture of the island',
      () =>
        Effect.gen(function* () {
          const url = yield* serveViewer
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          const { page } = yield* Effect.acquireRelease(
            openPage(browser, `${url}/?plugin=backlog&scene=backlog-phone&viewport=390&scheme=dark`, { width: 390, height: 844 }),
            (opened: OpenedPage) => Effect.promise(() => opened.page.close()),
          )
          yield* Effect.promise(() => page.locator('#scene-frame[data-scene-mount="mounted"]').waitFor({ timeout: 0 }))
          const boxes = yield* Effect.promise(() =>
            page.locator('#scene-frame').evaluate(frame => {
              const box = frame.getBoundingClientRect()
              // The island's own extent: every element the scene drew inside the frame.
              const drawn = [...frame.children].map(child => child.getBoundingClientRect())
              return {
                frame: { x: box.x, y: box.y, width: box.width, height: box.height },
                island: {
                  x: Math.min(...drawn.map(rect => rect.x)),
                  y: Math.min(...drawn.map(rect => rect.y)),
                  width: Math.max(...drawn.map(rect => rect.right)) - Math.min(...drawn.map(rect => rect.x)),
                  height: Math.max(...drawn.map(rect => rect.bottom)) - Math.min(...drawn.map(rect => rect.y)),
                },
                drawn: drawn.length,
              }
            }),
          )
          assert.isAbove(boxes.drawn, 0, 'the scene drew its island inside the frame')
          for (const edge of ['x', 'y', 'width', 'height'] as const)
            assert.closeTo(
              boxes.frame[edge],
              boxes.island[edge],
              0.5,
              `the phone frame's ${edge} is the island's: a capture of the frame is a capture of the island`,
            )
        }),
      120_000,
    )
  })
})
