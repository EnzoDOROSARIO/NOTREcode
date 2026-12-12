import type { ChatBinding, ChatPause } from './contracts.ts'

const second = 1_000
const minute = 60 * second
const hour = 60 * minute
const day = 24 * hour
const week = 7 * day

/** Each unit a person types, largest first, with its words: the order `spanText` picks the largest exact one in. */
const units = [
  { millis: week, name: 'week', words: ['w', 'week', 'weeks'] },
  { millis: day, name: 'day', words: ['d', 'day', 'days'] },
  { millis: hour, name: 'hour', words: ['h', 'hr', 'hrs', 'hour', 'hours'] },
  { millis: minute, name: 'minute', words: ['m', 'min', 'mins', 'minute', 'minutes'] },
  { millis: second, name: 'second', words: ['s', 'sec', 'secs', 'second', 'seconds'] },
  { millis: 1, name: 'ms', words: ['ms', 'milli', 'millis'] },
] as const

const utc = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`

/** A pause's length the way a person said it: `2 hours`, `30 minutes`, `20 ms`. */
const spanText = (millis: number) => {
  const unit = units.find(each => millis % each.millis === 0)
  if (unit === undefined || unit.name === 'ms') return `${millis} ms`
  const count = millis / unit.millis
  return `${count} ${unit.name}${count === 1 ? '' : 's'}`
}

/** What a pause means: how long a person asked for, which mirrors it holds, while when, and the lines chat reads. */
export class ChatPauses {
  /** `30 minutes`, `1 hour`, `2d`, `1.5h` in milliseconds; anything else is not a duration a person meant. */
  static durationOf(text: string): number | undefined {
    const match = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/u.exec(text.trim().toLowerCase())
    if (match === null) return undefined
    const word = match[2] ?? ''
    const unit = units.find(each => each.words.some(known => known === word))
    const amount = Number(match[1])
    if (unit === undefined || !(amount > 0)) return undefined
    const millis = Math.round(amount * unit.millis)
    return millis > 0 && millis <= 365 * day ? millis : undefined
  }

  /** Whether this pause is about this mirror: everything, its channel, or its thread. */
  static covers(pause: ChatPause, binding: Pick<ChatBinding, 'thread' | 'channel'>): boolean {
    return (
      pause.scope === 'all' || (pause.scope === 'channel' && pause.target === binding.channel) || (pause.scope === 'thread' && pause.target === binding.thread)
    )
  }

  /** A pause still holds until its end time; one with none holds until someone resumes it. */
  static holds(pause: ChatPause, now: number): boolean {
    return pause.until === null || pause.until > now
  }

  /** The line each paused mirror gets. */
  static pausedLine(pause: ChatPause): string {
    return `⏸ Answers paused by ${pause.pausedBy} ${pause.until === null ? 'until resumed' : `until ${utc(pause.until)}`}. Messages here are still added to the NOTREcode thread; they start nothing until then.`
  }

  /** The line each mirror it covered gets when a pause ends: who resumed it, or that its time ran out. */
  static resumedLine(pause: ChatPause, resumedBy: string | null): string {
    if (resumedBy !== null || pause.until === null) return `▶ Answers resumed by ${resumedBy ?? 'the owner'}.`
    return `▶ Answers resumed: the pause for ${spanText(pause.until - pause.pausedAt)} ended.`
  }
}
