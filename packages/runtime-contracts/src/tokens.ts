const encoder = new TextEncoder()

/**
 * Whether a presented bearer value is the expected one, in a time that does not depend on how much of it is right: the
 * lengths are compared first and the bytes then in one accumulate-XOR pass, so a wrong token costs the same as a right
 * one whatever prefix it shares. An unset expectation matches nothing — an empty configured token is a missing token,
 * never a wildcard — and neither value is logged or returned. This module imports nothing, so the R2 Worker bundles it
 * without the workspace behind it.
 */
export const sameToken = (presented: string, expected: string): boolean => {
  if (expected === '') return false
  const left = encoder.encode(presented)
  const right = encoder.encode(expected)
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  return difference === 0
}
