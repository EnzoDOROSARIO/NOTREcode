interface PageSignalTiming {
  now?: typeof import('./signal-timing.ts').signalTiming
}

/**
 * When a view hears a change (`signal-timing.ts`), which the page puts here after its first paint. Until then a view
 * counts as shown and waits for nothing: it reads more often than it must and never keeps an old value.
 */
export const pageSignalTiming: PageSignalTiming = {}
