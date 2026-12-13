import { Effect } from 'effect'

/** The shortest prefix an id-taking command accepts: the first characters a list's `head:8` render prints. */
export const minIdPrefix = 8

/** What an id, or the prefix of one, names among the ids a store holds. */
export type IdPrefixResolution =
  | { readonly _tag: 'Found'; readonly id: string }
  | { readonly _tag: 'TooShort'; readonly prefix: string }
  | { readonly _tag: 'Ambiguous'; readonly prefix: string; readonly candidates: ReadonlyArray<string> }
  | { readonly _tag: 'None'; readonly prefix: string }

/**
 * Resolves one id from what a person can copy out of a list: the full id, or any unique prefix of at least
 * `minIdPrefix` characters. `candidates` is the caller's own query (`WHERE id >= prefix AND id < prefix + '\uffff'`),
 * given the trimmed prefix, so a store lookup stays in its plugin; the helper only decides, and it filters the answer
 * itself so a looser query (a case-insensitive `LIKE`, a wildcard) can never widen what a caller typed.
 *
 * It decides over the ids the query names, not over the rows it returned: a store that reaches one id twice (two
 * joins onto the same row) answered with that id twice, and that is one id, not two.
 */
export const resolveIdPrefix = <E>(options: {
  readonly raw: string
  readonly candidates: (prefix: string) => Effect.Effect<ReadonlyArray<string>, E>
}): Effect.Effect<IdPrefixResolution, E> =>
  Effect.gen(function* () {
    const prefix = options.raw.trim()
    const matching = prefix === '' ? [] : [...new Set((yield* options.candidates(prefix)).filter(id => id.startsWith(prefix)))]

    const exact = matching.find(id => id === prefix)
    if (exact !== undefined) return { _tag: 'Found', id: exact }
    if (prefix.length < minIdPrefix) return { _tag: 'TooShort', prefix }
    const [only] = matching
    if (only === undefined) return { _tag: 'None', prefix }
    if (matching.length > 1) return { _tag: 'Ambiguous', prefix, candidates: matching }
    return { _tag: 'Found', id: only }
  })
