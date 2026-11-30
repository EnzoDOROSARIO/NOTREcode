import type { Json } from 'effect/Schema'

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** A short age for a list row: `now`, `5m`, `3h`, `2d`, then the date. */
const relativeTime = (options: { readonly now: number; readonly at: number }): string => {
  const seconds = Math.max(0, Math.floor((options.now - options.at) / 1000))
  if (seconds < 60) return 'now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  const date = new Date(options.at)
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}`
}

/** `demo.write` reads as `Demo write`, `fs.read_file` as `Fs read file`. */
const toolLabel = (operationId: string): string => {
  const words = operationId.split(/[._-]+/).filter(word => word !== '')
  const sentence = words.join(' ')
  return sentence === '' ? operationId : `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`
}

const scalar = (value: Json): string => {
  if (typeof value === 'string') return value
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * `line` up to `max - 1` UTF-16 units, ending on a whole grapheme cluster so an astral emoji or a base letter with its
 * combining accent never arrives half cut, then the ellipsis that takes the last unit.
 */
const cutWhole = (line: string, max: number): string => {
  let end = 0
  for (const part of segmenter.segment(line)) {
    const next = end + part.segment.length
    if (next > max - 1) break
    end = next
  }
  return `${line.slice(0, end)}…`
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? cutWhole(line, max) : line
}

/** One line for a tool's arguments: a lone field's value, else `key value` pairs, cut at `max` characters. */
const summarizeInput = (input: Json, max = 80): string => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return clip(scalar(input), max)
  const entries = Object.entries(input)
  if (entries.length === 1) return clip(scalar(entries[0]?.[1] ?? null), max)
  return clip(entries.map(([key, value]) => `${key} ${scalar(value)}`).join(' · '), max)
}

const prettyJson = (value: Json): string => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))

/** A thread title from the first message: its first line, cut at 60 characters. */
const titleFrom = (text: string): string => clip(text.split('\n').find(line => line.trim() !== '') ?? text, 60)

/** How the UI words kernel values: ages, tool names, argument summaries, JSON and titles. */
export class Format {
  static readonly relativeTime = relativeTime
  static readonly toolLabel = toolLabel
  static readonly summarizeInput = summarizeInput
  static readonly prettyJson = prettyJson
  static readonly titleFrom = titleFrom
}
