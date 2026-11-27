/* oxlint-disable antislop/no-export-bag -- this module is the one file-name seam: the plugin, the tests and the CLI (D4) share these five pure helpers. */
/**
 * File names for dropped files. A drop is content-addressed and opaque, but the name still reaches a save dialog or a
 * shell, so it is reduced to one safe segment before it is stored or shown: directories stripped, `..` and leading dots
 * gone, control and bidirectional-override characters removed (a right-to-left override can disguise `gnp.exe` as
 * `gnp.txt`), Windows device names escaped and the result trimmed to 255 UTF-8 bytes.
 */

const reserved = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
])

/** Types that must never open by themselves: the UI warns, and the CLI never auto-opens or auto-runs them. */
const riskyExtensions = new Set(['exe', 'msi', 'bat', 'cmd', 'ps1', 'sh', 'command', 'app', 'dmg', 'pkg', 'jar', 'scr', 'lnk', 'vbs', 'js'])

const bidi = /[\u202A-\u202E\u2066-\u2069]/gu
// oxlint-disable-next-line eslint/no-control-regex -- stripping control characters is exactly what this does
const control = /[\u0000-\u001F\u007F]/gu
const fallback = 'file'
const maxBytes = 255

const encoder = new TextEncoder()

/** Cuts to at most `limit` UTF-8 bytes without splitting a code point, so the name survives every filesystem. */
const trimBytes = (value: string, limit: number): string => {
  if (encoder.encode(value).length <= limit) return value
  let out = ''
  let used = 0
  for (const character of value) {
    const size = encoder.encode(character).length
    if (used + size > limit) break
    out += character
    used += size
  }
  return out
}

/** Trims the stem, never the extension: a `.txt` that survived the bytes cap still says what it is. */
const trimName = (name: string): string => {
  if (encoder.encode(name).length <= maxBytes) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot) : ''
  const stem = dot > 0 ? name.slice(0, dot) : name
  return `${trimBytes(stem, Math.max(1, maxBytes - encoder.encode(extension).length))}${extension}`
}

export const safeFileName = (declared: string): string => {
  // Keep the last segment: `../../etc/passwd` names `passwd`, never a path.
  const segment = declared.split(/[\\/]/u).pop() ?? ''
  const cleaned = segment
    .replace(bidi, '')
    .replace(control, '')
    .trim()
    .replace(/^\.+/u, '')
    .replace(/[. ]+$/u, '')
  const named = cleaned === '' ? fallback : cleaned
  const stem = named.split('.')[0] ?? ''
  const guarded = reserved.has(stem.toUpperCase()) ? `_${named}` : named
  const trimmed = trimName(guarded).replace(/[. ]+$/u, '')
  return trimmed === '' ? fallback : trimmed
}

export const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot === -1 || dot === name.length - 1 ? '' : name.slice(dot + 1).toLowerCase()
}

/** Whether the name carries an extension that should never open by itself. */
export const riskyFileName = (name: string): boolean => riskyExtensions.has(extensionOf(name))

/** The bytes a base64 string carries, without decoding it: enough to refuse an oversize file before a store is touched. */
export const base64Bytes = (base64: string): number => {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}
