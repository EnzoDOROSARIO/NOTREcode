import { Effect } from 'effect'
import { Mac } from 'effect/crypto'
import { Hex } from 'effect/encoding'

const encoder = new TextEncoder()

/**
 * Read handles: `<expiresAt>.<hex HMAC-SHA256 of "<id>|<expiresAt>">`, signed with the database's own key. Stateless,
 * so any process on the same database redeems them, and they expire on their own; there is nothing to revoke.
 */
export const makeHandles = (options: { readonly key: Mac.Key; readonly mac: Mac.Mac['Service'] }) => {
  const payload = (id: string, expiresAt: number) => encoder.encode(`${id}|${expiresAt}`)
  return {
    issue: (id: string, expiresAt: number) =>
      Effect.map(Effect.orDie(options.mac.sign(options.key, payload(id, expiresAt))), tag => `${expiresAt}.${Hex.encode(tag)}`),
    /** True when the token was issued for `id` and has not expired at `now`. */
    verify: (id: string, token: string, now: number) =>
      Effect.gen(function* () {
        const [expires, signature] = token.split('.')
        const expiresAt = Number(expires)
        if (!Number.isSafeInteger(expiresAt) || expiresAt < now || signature === undefined || !/^[0-9a-f]{64}$/.test(signature)) return false
        const tag = Hex.decode(signature)
        if (tag._tag === 'Failure') return false
        return yield* Effect.orDie(options.mac.verify(options.key, tag.success, payload(id, expiresAt)))
      }),
  }
}

export type Handles = ReturnType<typeof makeHandles>
