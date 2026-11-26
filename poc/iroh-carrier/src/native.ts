import * as iroh from '@number0/iroh'

/**
 * The iroh binding, behind one module so a bundler can swap it per target: `bench/compile.mjs` replaces this file with a
 * `require` of the platform package the compiled binary embeds (`@number0/iroh-darwin-arm64` here), and a target with no
 * prebuild (Intel Mac) gets `undefined`, which the spike reads as "no iroh on this machine".
 */
export type Iroh = typeof iroh

export const loadIroh = async (): Promise<Iroh> => iroh
