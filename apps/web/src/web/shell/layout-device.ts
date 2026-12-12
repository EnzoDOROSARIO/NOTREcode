const deviceKey = 'notrecode.device'

/** This browser profile's device id: minted once, kept in `localStorage`; layouts are saved per device. */
const idOf = (storage: Storage): string => {
  const known = storage.getItem(deviceKey)
  if (known !== null && /^[A-Za-z0-9._-]{1,128}$/.test(known)) return known
  // getRandomValues, not randomUUID: a phone opening the app over plain HTTP on the LAN is not a secure context.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const minted = `web-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
  storage.setItem(deviceKey, minted)
  return minted
}

/** The id `docklayout.*` saves this browser's layout under; `''` where the page has no storage. */
const current = (): string => {
  try {
    return idOf(globalThis.localStorage)
  } catch {
    return ''
  }
}

export class LayoutDevice {
  static readonly idOf = idOf
  static readonly current = current
}
