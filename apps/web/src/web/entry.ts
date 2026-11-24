import 'yumcss:css'
import './base.css'
import { BrowserSocket } from '@effect/platform-browser'
import { Layer } from 'effect'
import { Runtime } from 'foldkit'
import { Style } from 'foldkit-mixins'
import { AppStyle } from 'foldkit-mixins/app'
import { Module } from 'foldkit-surface'
import { kernelClientLayer } from './kernel-client.ts'
import { threadsApplication, uiModule } from './main.ts'

const meta = (name: string): string => document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? ''

const findings = Module.validate(uiModule)
if (findings.length > 0)
  throw new Error(`UI contributions declare unknown Model paths or Messages; fix their Surfaces: ${findings.map(finding => finding.message).join('; ')}`)

const url = meta('maocode-ws')
const token = meta('maocode-token')
if (url === '' || token === '')
  throw new Error('the page has no maocode-ws/maocode-token meta tags; run the dev server with `pnpm run dev` instead of opening index.html.')

// The shipped Foldkit theme styles the widgets (buttons, dialog, tabs); the views' own styles are the atomic `yumcss:css`.
Style.install(AppStyle.make({}).stylesheet)

const container = document.getElementById('app')
if (container === null) throw new Error('the page has no #app element; restore index.html.')

const application = Runtime.makeApplication({
  ...threadsApplication,
  container,
  resources: kernelClientLayer({ url, token }).pipe(Layer.provide(BrowserSocket.layerWebSocketConstructor), Layer.orDie),
})

Runtime.run(application)
