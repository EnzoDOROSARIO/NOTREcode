import { Option, Schema } from 'effect'

/**
 * What a warm session's CLI waits on: each `control_request` it printed that nobody answered yet. The keeper ends a CLI
 * left with one and with nobody attached (`unansweredMs`): its answer can only come from a server. A server that attaches
 * is told the open ones (`Welcome.asks`): a turn reads the session from a later line, and would never see them.
 */

/** One request the CLI waits on: the line it printed, and that line's number. */
export interface OpenAsk {
  readonly seq: number
  readonly text: string
}

const Frame = Schema.Struct({
  type: Schema.Literals(['control_request', 'control_cancel_request', 'control_response', 'result']),
  request_id: Schema.optionalKey(Schema.String),
  response: Schema.optionalKey(Schema.Struct({ request_id: Schema.optionalKey(Schema.String) })),
})
const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(Frame))

export const makeOpenAsks = () => {
  const open = new Map<string, OpenAsk>()
  let askedAt = 0

  return {
    /** A line the CLI printed at `at`: it asks, takes an ask back, or ended the turn it asked in. */
    printed: (line: string, seq: number, at: number) => {
      const frame = Option.getOrUndefined(decodeFrame(line))
      if (frame?.type === 'result') open.clear()
      if (frame?.request_id === undefined) return
      if (frame.type === 'control_request') {
        open.set(frame.request_id, { seq, text: line })
        askedAt = at
      }
      if (frame.type === 'control_cancel_request') open.delete(frame.request_id)
    },
    /** What a server wrote to the CLI's stdin, one or more lines: an answer closes its ask. */
    written: (text: string) => {
      if (open.size === 0) return
      for (const line of text.split('\n')) {
        const frame = Option.getOrUndefined(decodeFrame(line))
        if (frame?.type === 'control_response' && frame.response?.request_id !== undefined) open.delete(frame.response.request_id)
      }
    },
    waiting: () => open.size > 0,
    /** When the CLI last asked something; 0 before its first request. */
    askedAt: () => askedAt,
    /** Every request still open, oldest first. */
    list: (): ReadonlyArray<OpenAsk> => [...open.values()],
  }
}
