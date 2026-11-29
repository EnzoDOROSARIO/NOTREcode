import { browserStore, kernelStore, LayoutStore, type LayoutStoreShape } from '@maocode/docklayout'
import { Effect, Layer, Option } from 'effect'
import { KernelClient } from '../kernel-client.ts'
import { applyThreadUrl } from '../layout-url.ts'
import { PageUrl } from '../url-state.ts'
import { viewer } from '../viewer.ts'
import { ShellLayout } from './shell-layout.ts'

const deviceKey = 'maocode.device'
const legacyKey = 'maocode.layout'

/** This browser profile's device id: minted once, kept in `localStorage`; layouts are saved per device. */
const deviceId = (storage: Storage): string => {
  const known = storage.getItem(deviceKey)
  if (known !== null && /^[A-Za-z0-9._-]{1,128}$/.test(known)) return known
  // getRandomValues, not randomUUID: a phone opening the app over plain HTTP on the LAN is not a secure context.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const minted = `web-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
  storage.setItem(deviceKey, minted)
  return minted
}

/**
 * The layout lives in the kernel (`docklayout.*`, per device, presets per user), so every channel sees it and a
 * reinstalled browser profile restores its presets. A layout an older build kept in `localStorage` is read once when
 * the device has none on the server; the next change saves it to the kernel and the browser copy is dropped.
 */
const withBrowserFallback = (kernel: LayoutStoreShape, storage: Storage): LayoutStoreShape => {
  const legacy = browserStore({ key: legacyKey, storage })
  return {
    ...kernel,
    load: kernel.load.pipe(Effect.flatMap(document => (document !== null || storage.getItem(legacyKey) === null ? Effect.succeed(document) : legacy.load))),
    save: document => kernel.save(document).pipe(Effect.tap(() => Effect.sync(() => storage.removeItem(legacyKey)))),
  }
}

/**
 * The URL carries the open thread and its panel (`?thread=…&panel=…`, plans/plugin-ui.md K, QA #25): a load applies
 * the link's state to the restored layout, and the shell writes the focused thread back from its own Model
 * (`shell-subscriptions.ts`), so a thread a panel just created is in the URL too. `url-state.ts` owns the vocabulary.
 */
const withThreadUrl = (kernel: LayoutStoreShape): LayoutStoreShape => ({
  ...kernel,
  load: kernel.load.pipe(
    Effect.map(document => {
      const url = PageUrl.read()
      if (document !== null) return applyThreadUrl(document, url)
      const fallback = ShellLayout.defaultDocument()
      const applied = applyThreadUrl(fallback, url)
      return applied === fallback ? null : applied
    }),
  ),
})

export const layoutStoreLayer = Layer.effect(
  LayoutStore,
  KernelClient.use(client =>
    Effect.sync(() => {
      const storage = globalThis.localStorage
      // A guest's layout is this browser's: `@guest` has no `docklayout.set` (an invitation guest reads the installation,
      // it never writes it), so the server would refuse every save and the page would repeat a "not saved" notice. It
      // lives under the guest's own participant, so two people in one browser profile keep their own arrangement.
      const store = Option.match(viewer.participant, {
        onNone: () => withBrowserFallback(kernelStore({ device: deviceId(storage), invoke: client.invoke }), storage),
        onSome: participant =>
          participant.startsWith('guest:')
            ? browserStore({ key: `${legacyKey}.${participant}`, storage })
            : withBrowserFallback(kernelStore({ device: deviceId(storage), invoke: client.invoke }), storage),
      })
      return LayoutStore.of(withThreadUrl(store))
    }),
  ),
)
