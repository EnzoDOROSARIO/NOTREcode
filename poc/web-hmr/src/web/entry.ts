import { BrowserSocket } from '@effect/platform-browser'
import { Layer } from 'effect'
import { Runtime } from 'foldkit'
import { kernelClientLayer } from './kernel-client.ts'
import { threadsApplication } from './main.ts'

const application = Runtime.makeApplication({
  ...threadsApplication,
  container: document.getElementById('app'),
  resources: kernelClientLayer(document.querySelector('meta[name="kernel-url"]')?.getAttribute('content') ?? 'ws://127.0.0.1:0').pipe(
    Layer.provide(BrowserSocket.layerWebSocketConstructor),
    Layer.orDie,
  ),
})

Runtime.run(application)
