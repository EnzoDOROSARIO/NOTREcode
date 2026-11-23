import { BrowserSocket } from '@effect/platform-browser'
import { Layer } from 'effect'
import { Runtime } from 'foldkit'
import { Style } from 'foldkit-mixins'
import { AppStyle } from 'foldkit-mixins/app'
import { Module } from 'foldkit-surface'
import { kernelClientLayer } from './kernel-client.ts'
import { threadsApplication, uiModule } from './main.ts'

const surfaceFindings = Module.validate(uiModule)
if (surfaceFindings.length > 0) {
  throw new Error(`UI contributions declare unknown Model paths or Messages; fix their Surfaces: ${surfaceFindings.map(finding => finding.message).join('; ')}`)
}

Style.install(AppStyle.make({ colorScheme: 'light' }).stylesheet)

const application = Runtime.makeApplication({
  ...threadsApplication,
  container: document.getElementById('app'),
  resources: kernelClientLayer(document.querySelector('meta[name="kernel-url"]')?.getAttribute('content') ?? 'ws://127.0.0.1:0').pipe(
    Layer.provide(BrowserSocket.layerWebSocketConstructor),
    Layer.orDie,
  ),
})

Runtime.run(application)
