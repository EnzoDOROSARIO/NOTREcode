export const newId = () => crypto.randomUUID()
export const globalId = () => globalThis.crypto.randomUUID()
export const windowId = () => window.crypto.randomUUID()
