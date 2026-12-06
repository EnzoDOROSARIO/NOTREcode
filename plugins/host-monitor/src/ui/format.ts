/** The host readings' units, one wording for the Host panel and the status bar items. */

const byteUnits = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** `1.4 GB`, `512 MB`: binary steps, one decimal under ten, as Activity Monitor prints memory. */
const bytes = (value: number): string => {
  let scaled = value
  let unit = 0
  while (scaled >= 1024 && unit < byteUnits.length - 1) {
    scaled /= 1024
    unit += 1
  }
  return `${unit === 0 || scaled >= 10 ? Math.round(scaled) : scaled.toFixed(1)} ${byteUnits[unit]}`
}

const percent = (value: number): string => `${value >= 10 ? Math.round(value) : value.toFixed(1)}%`

export class HostFormat {
  static readonly bytes = bytes
  static readonly percent = percent
}
