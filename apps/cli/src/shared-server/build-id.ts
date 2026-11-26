import * as Digest from 'effect/crypto/Digest'
import { Effect, Path } from 'effect'

declare global {
  /**
   * Injected by `apps/cli/build.ts` through rolldown's `transform.define`, which replaces `globalThis.MAO_BUILD_ID` with a
   * literal: `<builtAtMs base36>-<8 hex>`. Left undeclared by `node apps/cli/src/main.ts`, which runs from sources.
   */
  var MAO_BUILD_ID: string | undefined
}

const injected = (): string | undefined => globalThis.MAO_BUILD_ID

/**
 * When this build was made, from its id; `undefined` for a source checkout. Slots compare it to drain an older build
 * instead of killing a turn it is running: same numbers, newer wins.
 */
export const builtAtOf = (id: string): number | undefined => {
  if (id.startsWith('source-')) return undefined
  const match = /^([\da-z]{6,10})-[\da-f]{8}$/u.exec(id)
  if (match?.[1] === undefined) return undefined
  const builtAt = Number.parseInt(match[1], 36)
  return Number.isSafeInteger(builtAt) ? builtAt : undefined
}

const encoder = new TextEncoder()

/**
 * The build half of a slot name: the injected id, else `source-<16 hex sha256(checkout root)>` so two checkouts never
 * share a slot and one checkout always does.
 */
export const buildKey = Effect.gen(function* () {
  const known = injected()
  if (known !== undefined) return known
  const path = yield* Path.Path
  const root = yield* path.fromFileUrl(new URL('../../../..', import.meta.url))
  const digest = yield* Digest.Digest
  const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(root))
  return `source-${hash.slice(0, 16)}`
}).pipe(Effect.provide(Digest.layerWebCrypto))
