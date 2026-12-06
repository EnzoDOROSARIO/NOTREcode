import { defineThemeDecoration } from '@maocode/web-plugin/theme-decoration'

/**
 * The Koi Pond theme: koipond's Natural look (`../vendor/koipond`, MIT, see its NOTICE.md), the koi under teal water,
 * one centred picture covering the area behind the conversation, under the scene's glass (dshfiles `scene-catalog.ts`:
 * #176068 at 10 %). The picture is an asset of its own, fetched the first time the theme shows. With motion on, the koi
 * swim: `pond-motion.ts` (a chunk of its own, with three.js only in its worker) draws the pond over the picture, as
 * dshfiles' pond stage does.
 */
const still = new URL('../vendor/koipond/look-natural.webp', import.meta.url).href

/** The moving pond's chunk is gone (a build replaced under the open page): the still picture stays. */
const stillPicture = (error: unknown) =>
  console.warn(`The Koi Pond theme shows its still picture: its moving pond did not load (${String(error)}). Reload the page for motion.`)

export default defineThemeDecoration(({ host, moving, frameRate }) => {
  const picture = document.createElement('div')
  picture.dataset['themeScene'] = 'koi-pond'
  Object.assign(picture.style, {
    position: 'absolute',
    inset: '0',
    backgroundImage: `url("${still}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  })
  const glass = document.createElement('div')
  Object.assign(glass.style, { position: 'absolute', inset: '0', backgroundColor: '#176068', opacity: '0.1' })
  host.append(picture, glass)
  let live = true
  let stopMotion: (() => void) | undefined
  if (moving)
    import('./pond-motion.ts')
      .then(motion => {
        if (!live) return
        stopMotion = motion.animatePond({
          host,
          before: glass,
          frameRate,
          onCanvas: drawing => {
            picture.style.visibility = drawing ? 'hidden' : 'visible'
          },
        })
      })
      .catch(stillPicture)
  return () => {
    live = false
    stopMotion?.()
    picture.remove()
    glass.remove()
  }
})
