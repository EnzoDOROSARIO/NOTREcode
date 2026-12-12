/**
 * A thread's title from the message that starts it: its first non-blank line, on one line, cut to fit a list. The web
 * composer, the TUI, `notre chat`, `notre -p` and the REPL all title a new thread with it, so a title still equal to
 * `fromMessage(first message)` is one nobody named, which is what lets a generated title replace it and never a rename.
 *
 * Terminal escapes and invisible or direction-changing characters are dropped (as DSH's `normalizeSessionTitle` does):
 * a title is drawn in a terminal and in a list, where either would mislead.
 */

/** A title list's width: the sidebar shows about this much. */
const maxLength = 60

// oxlint-disable-next-line no-control-regex -- the escape sequences are what this strips
const terminalEscape = /(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)|(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]|\u001B[@-_]/gu
// oxlint-disable-next-line no-control-regex -- the control characters are what this strips
const controlCharacter = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu
const invisibleCharacter = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu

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

/** `text` on one line: escapes and invisible characters gone, every run of whitespace one space. */
const oneLine = (text: string): string =>
  text.replace(terminalEscape, '').replace(controlCharacter, '').replace(invisibleCharacter, '').replace(/\s+/gu, ' ').trim()

/** The title a thread gets from its first message; `untitled` when the message has no text. */
const fromMessage = (message: string): string => {
  const line = oneLine(message.split('\n').find(candidate => oneLine(candidate) !== '') ?? '')
  if (line === '') return 'untitled'
  return line.length > maxLength ? cutWhole(line, maxLength) : line
}

export class ThreadTitles {
  static readonly fromMessage = fromMessage
}
