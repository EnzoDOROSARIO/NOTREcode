/** Moves the named files to the front, in the order they are named; the others keep theirs. */
const namedFirst = <A>(input: { readonly items: ReadonlyArray<A>; readonly named: ReadonlyArray<string>; readonly fileOf: (item: A) => string }) => {
  const place = new Map(input.named.map((file, index) => [file, index]))
  const at = (item: A) => place.get(input.fileOf(item)) ?? input.named.length

  return input.items.toSorted((a, b) => at(a) - at(b))
}

/**
 * Files a landing gate expects to be red, named by `LAND_RED_FIRST` separated by spaces (`lander red-first` picks them,
 * `land-git.sh` exports them, `vitest.config.ts` reads it). The name has no `NOTRECODE_` prefix because the result cache
 * keys on every variable that has one, and an order changes no result.
 */
const named = (value: string | undefined): ReadonlyArray<string> => (value ?? '').split(/\s+/u).filter(file => file !== '')

export const RedFirst = { named, namedFirst } as const
