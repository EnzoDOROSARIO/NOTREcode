// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ImageGallery } from '@notrecode/threads/web/image-gallery-component'
import { ImageZoom, ZoomImage, type ZoomGesture } from '@notrecode/threads/web/image-zoom'

/**
 * Any image in a thread opens the gallery, and the gallery zooms for real: ⌘/Ctrl + wheel (a trackpad's pinch) and a
 * two-finger pinch zoom around the point they turn on, a drag pans while zoomed, a double click (a double tap) goes to the
 * picture's own pixels and back to fit, and + − 0 are the keys. ← and → and Escape keep their own test beside this one.
 */

const box = { width: 800, height: 600 }

const images = [
  { uri: 'artifact:a', name: 'a.png', src: 'data:image/png;base64,AAAA', place: { number: 1, of: 2 } },
  { uri: 'artifact:b', name: 'b.png', src: 'data:image/png;base64,BBBB', place: { number: 2, of: 2 } },
]

const stage = Locator.attr('data-part', 'gallery-stage')
const shown = Locator.attr('data-gallery-image', 'artifact:a')

describe('the image gallery’s zoom', () => {
  it.effect('opens fitted, zooms around the pointer, pans by a drag, and goes back to fit', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImageGallery, { images, index: 0, menu: null })
      s.expectMount(ZoomImage({ uri: 'artifact:a' }))
      s.expect(Locator.attr('data-part', 'gallery-count')).toHaveText('Image 1 of 2 · a.png')
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '100')
      s.expect(shown).toHaveAttribute('style', false)
      // ⌘/Ctrl + wheel, or a trackpad's pinch: the multiplier, and the point it turns around, in the box's px.
      s.mounted(ZoomImage, { _tag: 'Zoomed', factor: 2, cx: 400, cy: 300, box })
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '200')
      // Around the box's middle: the picture keeps that point still, so its top-left moves by half its size.
      s.expect(shown).toHaveAttribute('style', /translate\(-400px, -300px\) scale\(2(?:\.[05])?\)/u)
      // A drag of 150 × 100 px while zoomed pans it by exactly that, within what the box holds.
      s.mounted(ZoomImage, { _tag: 'Panned', dx: 150, dy: 100, box })
      s.expect(shown).toHaveAttribute('style', /translate\(-250px, -200px\)/u)
      // A double click (a double tap) on a zoomed picture goes back to fit; on a fitted one, to its own pixels.
      s.mounted(ZoomImage, { _tag: 'Toggled', cx: 400, cy: 300, actual: 2.5, box })
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '100')
      s.expect(shown).toHaveAttribute('style', false)
      s.mounted(ZoomImage, { _tag: 'Toggled', cx: 400, cy: 300, actual: 2.5, box })
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '250')
      // The keys: + zooms around the box's middle, − back out, 0 goes home.
      s.mounted(ZoomImage, { _tag: 'Zoomed', factor: 1.5, cx: 400, cy: 300, box })
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '375')
      s.mounted(ZoomImage, { _tag: 'Fitted' })
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '100')
      // Fit is the floor: a wheel notch down never shrinks the picture past its box, so nothing pans either.
      s.mounted(ZoomImage, { _tag: 'Panned', dx: 150, dy: 100, box })
      s.expect(shown).toHaveAttribute('style', false)
      s.mounted(ZoomImage, { _tag: 'Zoomed', factor: 0.5, cx: 400, cy: 300, box })
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '100')
      // Stepping to another picture (the strip's thumb here, since a scene cannot change its props) opens fitted again.
      s.mounted(ZoomImage, { _tag: 'Zoomed', factor: 2, cx: 400, cy: 300, box })
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '200')
      s.click(Locator.attr('data-gallery-thumb', 'artifact:b')).emitted({ _tag: 'Stepped', delta: 1 })
      s.expect(stage).toHaveAttribute('data-gallery-zoom', '100')
    }),
  )

  it.effect('the picture itself: ⌘/Ctrl + wheel and a pinch zoom, a drag pans, a double click asks for actual size, + − 0 are keys', () =>
    Effect.sync(() => {
      document.body.innerHTML =
        '<dialog><div data-part="image-gallery" id="frame"><div id="stage"><img id="shot" src="data:image/png;base64,AAAA"></div></div></dialog>'
      const frame = document.getElementById('frame') ?? document.body
      const stage = document.getElementById('stage') ?? document.body
      const picture = document.getElementById('shot') ?? document.body
      // happy-dom computes no layout: the box, and the picture's own pixels, are the test's.
      stage.getBoundingClientRect = () => ({ left: 100, top: 50, width: 800, height: 600, right: 900, bottom: 650, x: 100, y: 50, toJSON: () => ({}) })
      Object.defineProperty(picture, 'naturalWidth', { value: 1_600 })
      const heard: Array<ZoomGesture> = []
      const detach = ImageZoom.attach(stage, gesture => heard.push(gesture))
      // happy-dom's `WheelEvent` reads none of the mouse fields a browser sends: the test sets `clientX`, `clientY` and
      // the keys the browser put on the event.
      const wheel = (init: {
        readonly deltaY: number
        readonly clientX: number
        readonly clientY: number
        readonly ctrlKey?: boolean
        readonly metaKey?: boolean
      }) => {
        const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: init.deltaY })
        Object.defineProperties(event, {
          clientX: { value: init.clientX },
          clientY: { value: init.clientY },
          ctrlKey: { value: init.ctrlKey === true },
          metaKey: { value: init.metaKey === true },
        })
        picture.dispatchEvent(event)
      }
      // The picture itself carries the events; the stage under it hears them, as it does in the browser.
      const touch = (type: string, pointerId: number, clientX: number, clientY: number) =>
        picture.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType: 'touch', clientX, clientY }))
      const mouse = (type: string, clientX: number, clientY: number) =>
        picture.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 }))

      // A plain wheel is the page's, not ours.
      wheel({ deltaY: -100, clientX: 500, clientY: 350 })
      assert.deepStrictEqual(heard, [], 'a plain wheel leaves the picture alone')
      // ⌘/Ctrl + wheel over (500, 350), which is 400 × 300 px into the box: a notch in, and the point it turns on.
      wheel({ deltaY: -100, ctrlKey: true, clientX: 500, clientY: 350 })
      const [notch] = heard
      assert.strictEqual(notch?._tag, 'Zoomed')
      assert.isAbove(notch?._tag === 'Zoomed' ? notch.factor : 0, 1, 'a notch up zooms in')
      assert.deepInclude(notch, { cx: 400, cy: 300 })
      wheel({ deltaY: 100, metaKey: true, clientX: 500, clientY: 350 })
      assert.isBelow(heard[1]?._tag === 'Zoomed' ? heard[1].factor : 1, 1, '⌘ works too, and a notch down zooms out')

      // Two fingers: a pinch reports how much further apart they moved, around their middle.
      heard.length = 0
      touch('pointerdown', 1, 400, 300)
      touch('pointerdown', 2, 600, 300)
      touch('pointermove', 2, 700, 300)
      assert.deepStrictEqual(heard, [{ _tag: 'Zoomed', factor: 1.5, cx: 450, cy: 250, box: { width: 800, height: 600 } }])
      touch('pointercancel', 2, 700, 300)
      touch('pointerup', 1, 400, 300)

      // One finger (or a mouse) drags the picture: the move is the pan.
      heard.length = 0
      touch('pointerdown', 3, 400, 300)
      touch('pointermove', 3, 450, 330)
      touch('pointerup', 3, 450, 330)
      assert.deepStrictEqual(heard, [{ _tag: 'Panned', dx: 50, dy: 30, box: { width: 800, height: 600 } }])
      // A press that never moves pans nothing.
      assert.strictEqual(heard.length, 1)

      // A double click (a double tap on a phone) asks for the picture's own pixels: 1600 px over an 800 px box.
      heard.length = 0
      mouse('dblclick', 500, 350)
      assert.deepStrictEqual(heard, [{ _tag: 'Toggled', cx: 400, cy: 300, actual: 2, box: { width: 800, height: 600 } }])

      // The keys go to the dialog the picture sits in, so they work wherever its focus is.
      heard.length = 0
      const key = (pressed: string) => frame.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true, cancelable: true }))
      key('+')
      key('-')
      key('0')
      assert.deepStrictEqual(
        heard.map(gesture => gesture._tag),
        ['Zoomed', 'Zoomed', 'Fitted'],
      )
      assert.deepInclude(heard[0], { factor: 1.5, cx: 400, cy: 300 })
      assert.deepInclude(heard[1], { factor: 1 / 1.5, cx: 400, cy: 300 })

      // Detached with the picture, a listener answers nothing more.
      detach()
      key('+')
      assert.strictEqual(heard.length, 3)
    }),
  )
})
