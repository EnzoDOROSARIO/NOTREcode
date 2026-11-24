import 'yumcss:css'
import './base.css'
import { BrowserSocket } from '@effect/platform-browser'
import { RelaySocket } from '@maocode/relay/client'
import { Layer, Option } from 'effect'
import { Runtime } from 'foldkit'
import { Style } from 'foldkit-mixins'
import { AppStyle } from 'foldkit-mixins/app'
import { Module } from 'foldkit-surface'
import { kernelClientLayer } from './kernel-client.ts'
import { threadsApplication, uiModule } from './main.ts'
import { Pairing } from './pair.ts'

const meta = (name: string): string => document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? ''

const findings = Module.validate(uiModule)
if (findings.length > 0)
  throw new Error(`UI contributions declare unknown Model paths or Messages; fix their Surfaces: ${findings.map(finding => finding.message).join('; ')}`)

// The shipped Foldkit theme styles the widgets (buttons, dialog, tabs); the views' own styles are the atomic `yumcss:css`.
Style.install(AppStyle.make({}).stylesheet)

const container = document.getElementById('app')
if (container === null) throw new Error('the page has no #app element; restore index.html.')

/**
 * Three ways in: a pairing link in the fragment opens the pairing page; `?relay=1`, or a page served without the dev
 * meta tags, connects through the relay with the credentials this browser paired with; otherwise the dev transport.
 */
const pairing = Pairing.linkOf(globalThis.location.hash)
const paired = Pairing.stored()
const viaRelay = new URLSearchParams(globalThis.location.search).has('relay') || meta('maocode-ws') === ''

const connection = () => {
  if (viaRelay && Option.isSome(paired))
    return kernelClientLayer({ url: RelaySocket.url(paired.value), token: paired.value.token }).pipe(
      Layer.provide(RelaySocket.layer(paired.value)),
      Layer.provide(BrowserSocket.layerWebSocketConstructor),
      Layer.orDie,
    )
  const url = meta('maocode-ws')
  const token = meta('maocode-token')
  if (url === '' || token === '')
    throw new Error(
      'this browser is not paired and the page has no maocode-ws/maocode-token meta tags: open a pairing link from `mao pair`, or run the dev server with `pnpm run dev`.',
    )
  return kernelClientLayer({ url, token }).pipe(Layer.provide(BrowserSocket.layerWebSocketConstructor), Layer.orDie)
}

if (Option.isSome(pairing)) Runtime.run(Runtime.makeApplication({ ...Pairing.application(pairing.value), container }))
else Runtime.run(Runtime.makeApplication({ ...threadsApplication, container, resources: connection() }))
