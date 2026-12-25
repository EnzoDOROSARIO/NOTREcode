import { Base64 } from 'effect/encoding'

/**
 * Takes a key out of a service's answer in every spelling a service commonly repeats it in: as it is, each character
 * percent-, JSON-, JavaScript- or HTML-escaped (also mixed and escaped twice), hex, and Base64 with anything before or
 * after it (`Basic` sign-in). A service that rewrites the key some other way still gives it away: a grant is for a
 * service a person trusts with the key.
 */

/** A hyphen stays as it is: escaping one outside a class is an error in a `u` pattern. */
const quoted = (text: string) => text.replaceAll(/[\\^$.*+?()[\]{}|/]/gu, String.raw`\$&`)
const anyCase = (hex: string) => hex.replaceAll(/[a-f]/gu, digit => `[${digit}${digit.toUpperCase()}]`)
const entities = new Map([
  ['&', 'amp'],
  ['<', 'lt'],
  ['>', 'gt'],
  ['"', 'quot'],
  ["'", 'apos'],
])

const spelling = (character: string) => {
  const code = character.charCodeAt(0)
  const hex = anyCase(code.toString(16).padStart(2, '0'))
  const entity = entities.get(character)

  return `(?:${[
    `%(?:25)*${hex}`,
    String.raw`\\+u00${hex}`,
    String.raw`\\+x${hex}`,
    `&(?:amp;)*#(?:[xX]0*${hex}|0*${code});`,
    ...(entity === undefined ? [] : [`&(?:amp;)*${entity};`]),
    ...(character === '\\' ? [String.raw`\\+`] : [String.raw`\\*${quoted(character)}`]),
  ].join('|')})`
}

/** Line breaks and colons a dump puts between hex or Base64 characters. */
const gap = String.raw`(?:\\+[rn]|[\s:])*`

/** A Base64 character at the edge of the key: a few of its bits are the key's, the rest its neighbour's. */
const edge = String.raw`(?:[A-Za-z0-9+/_-]|\\+/|%2[bBfF])`

/** Every Base64 character that holds a part of the key when `before` bytes stand in front of it. */
const base64 = (bytes: Uint8Array, before: number) => {
  const padded = new Uint8Array(before + bytes.length)
  padded.set(bytes, before)
  const text = Base64.encode(padded).replaceAll('=', '')
  const endsClean = padded.length % 3 === 0
  const whole = text.slice(Math.ceil((before * 4) / 3), endsClean ? undefined : -1)
  const own = [...whole].map(character => (character === '+' ? '(?:[+-]|%2[bB])' : character === '/' ? String.raw`(?:\\*\/|_|%2[fF])` : character)).join(gap)

  return `${before === 0 ? '' : `(?:${edge}${gap})?`}${own}${endsClean ? '' : `(?:${gap}${edge})?`}`
}

export const makeRedactor = (key: { readonly name: string; readonly value: string }) => {
  const bytes = new TextEncoder().encode(key.value)
  const pattern = new RegExp(
    [
      [...key.value].map(spelling).join(''),
      [...bytes].map(byte => anyCase(byte.toString(16).padStart(2, '0'))).join(gap),
      ...[0, 1, 2].map(before => base64(bytes, before)),
    ].join('|'),
    'gu',
  )

  return (text: string) => text.replaceAll(pattern, `[redacted:${key.name}]`)
}
