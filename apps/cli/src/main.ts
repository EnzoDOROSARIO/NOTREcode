#!/usr/bin/env -S node --max-semi-space-size=2
/**
 * The entry imports nothing eagerly: the CLI loads from `start.ts` on demand, so a build whose modules fail to load or
 * evaluate still reaches the last-known-good fallback instead of a bare stack trace (README "Last known good build").
 * If even the fallback cannot load (the breakage is in a chunk it shares), the hint is printed without it.
 */
const bootFailed = (error: unknown) =>
  import('./lkg/boot-failure.ts').then(
    module => module.handleBootFailure(error),
    () => {
      console.error('hint: mao and its last-known-good fallback both failed to load; run the pinned build directly: mao-lkg <same arguments>')
      throw error
    },
  )

import('./start.ts').then(module => module.start({ onBootFailure: bootFailed }), bootFailed)
