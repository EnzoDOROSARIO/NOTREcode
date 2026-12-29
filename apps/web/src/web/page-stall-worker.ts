/// <reference lib="webworker" />
import { pageWatch, type PageSample } from './page-stall.ts'
declare const self: DedicatedWorkerGlobalScope

// The main thread may never answer. Only open storage on an incident, replacing the previous report.
const save = (at: number, samples: ReadonlyArray<PageSample>) => {
  try {
    const open = indexedDB.open('notrecode.page-errors', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('stalls')
    open.onsuccess = () => {
      const db = open.result
      try {
        db.transaction('stalls', 'readwrite').objectStore('stalls').put({ at, samples }, 'latest')
      } finally {
        db.close()
      }
    }
  } catch {
    // Storage can be disabled. The console still gets the report.
  }
}

const watch = pageWatch()
const samples: PageSample[] = []
let incident: number | undefined
self.onmessage = (event: MessageEvent<PageSample>) => {
  watch.answer(performance.now())
  samples.push(event.data)
  if (samples.length > 6) samples.shift()
  if (incident !== undefined && performance.timeOrigin + performance.now() - incident > 600000) incident = undefined
  if (incident !== undefined && event.data.frame !== null && event.data.frame.ms >= 5000) {
    save(incident, samples)
    incident = undefined
  }
}
setInterval(() => {
  if (samples.length > 0 && watch.tick(performance.now())) {
    incident = Math.round(performance.timeOrigin + performance.now())
    save(incident, samples)
    console.error('Page unresponsive for five seconds. Reload to reconnect.', JSON.stringify(samples))
  }
}, 1000)
