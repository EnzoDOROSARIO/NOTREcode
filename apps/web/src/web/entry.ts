import 'yumcss:css'
import './base.css'
import { BrowserSocket } from '@effect/platform-browser'
import { Layer, Option } from 'effect'
import { Runtime } from 'foldkit'
import { Style } from 'foldkit-mixins'
import { AppStyle } from 'foldkit-mixins/app'
import { Theme } from 'foldkit-mixins/theme'
import { Module } from 'foldkit-surface'
import { kernelClientLayer } from './kernel-client.ts'
import { threadsApplication, uiModule } from './main.ts'
import { layoutStoreLayer } from './layout.ts'
import { registerServiceWorker } from './install.ts'
import { PageTheme } from './theme.ts'

const meta = (name: string): string => document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? ''

const findings = Module.validate(uiModule)
if (findings.length > 0)
  throw new Error(`UI contributions declare unknown Model paths or Messages; fix their Surfaces: ${findings.map(finding => finding.message).join('; ')}`)

// The Foldkit theme styles the widgets (buttons, dialog, tabs); its knobs follow DESIGN.md (graphite surfaces, cobalt
// accent) so a widget and a view never disagree. The views' own styles are the atomic `yumcss:css`.
const theme = Theme.make({
  accent: { hue: 264, chroma: { light: 0.19, dark: 0.16 }, lightness: { light: 52, dark: 72 } },
  surface: { hue: 264, saturation: { light: 0, dark: 0 }, lightness: { light: 100, dark: 16 } },
  shape: { radius: 1 },
})
Style.install(AppStyle.make({ theme }).stylesheet)
// The theme this browser painted last, before the first frame; the installation's `web.theme` follows once connected.
PageTheme.apply(PageTheme.stored())

const container = document.getElementById('app')
if (container === null) throw new Error('the page has no #app element; restore index.html.')

/**
 * Three ways in: a pairing link in the fragment opens the pairing page; `?relay=1`, or a page served without the dev
 * meta tags, connects through the relay with the credentials this browser paired with; otherwise the dev transport.
 * The pairing page and the relay client (its X25519/AES-GCM handshake) load only on the first two paths.
 */
const viaRelay = new URLSearchParams(globalThis.location.search).has('relay') || meta('maocode-ws') === ''

const relayConnection = async () => {
  const [{ Pairing }, { RelaySocket }] = await Promise.all([import('./pair.ts'), import('@maocode/relay/client')])
  const paired = Pairing.stored()
  if (Option.isNone(paired)) return Option.none()
  return Option.some(
    kernelClientLayer({ url: RelaySocket.url(paired.value), token: paired.value.token }).pipe(
      Layer.provide(RelaySocket.layer(paired.value)),
      Layer.provide(BrowserSocket.layerWebSocketConstructor),
      Layer.orDie,
    ),
  )
}

const devConnection = () => {
  const url = meta('maocode-ws')
  const token = meta('maocode-token')
  if (url === '' || token === '')
    throw new Error(
      'this browser is not paired and the page has no maocode-ws/maocode-token meta tags: open a pairing link from `mao pair`, or run the dev server with `pnpm run dev`.',
    )
  return kernelClientLayer({ url, token }).pipe(Layer.provide(BrowserSocket.layerWebSocketConstructor), Layer.orDie)
}

const start = async () => {
  if (new URLSearchParams(globalThis.location.search).has('gallery')) {
    const { galleryApplication } = await import('./gallery.ts')
    return Runtime.run(Runtime.makeApplication({ ...galleryApplication, container }))
  }
  if (globalThis.location.hash.length > 1) {
    const { Pairing } = await import('./pair.ts')
    const pairing = Pairing.linkOf(globalThis.location.hash)
    if (Option.isSome(pairing)) return Runtime.run(Runtime.makeApplication({ ...Pairing.application(pairing.value), container }))
  }
  const relay = viaRelay ? await relayConnection() : Option.none()
  const resources = Option.getOrElse(relay, devConnection)
  return Runtime.run(Runtime.makeApplication({ ...threadsApplication, container, resources: Layer.provideMerge(layoutStoreLayer, resources) }))
}

registerServiceWorker()
void start()
