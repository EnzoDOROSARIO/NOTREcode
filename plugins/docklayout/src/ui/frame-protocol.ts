import { DialogDecision, DialogRequest } from '@notrecode/ui-control/dialog'
import { Schema } from 'effect'

/**
 * What a sandboxed plugin frame and the page exchange over one `postMessage` channel, as Schemas: the frame says it is
 * ready and calls an operation by id, the page sends its input and the theme it painted and answers each call. Both
 * halves are described here, next to each other, so the page validates a message it did not write and encodes one it
 * does: a reply missing a field is a compile error in the page rather than a frame that waits forever, and a message the
 * frame adds later is refused here until both sides are updated.
 */

/**
 * The page's design tokens as they resolve now, for a frame that cannot read the page's stylesheet:
 * `{ scheme, name, tokens: { '--notre-color-fg': '#171717', … } }`. The scheme and theme are the page's own when it picked
 * them (`data-scheme`, `data-theme` on `<html>`), else the system's.
 */
export const FrameTheme = Schema.Struct({
  scheme: Schema.String,
  name: Schema.String,
  tokens: Schema.Record(Schema.String, Schema.String),
})
export type FrameTheme = typeof FrameTheme.Type

/**
 * What a frame sends: it loaded and wants its input, it calls an operation with encoded JSON, it asks a person a
 * question in the page dialog, or it opens a panel (a plugin's page), as an island's `OpenPanel` does. Opening is the
 * one page action a frame takes: it moves the page, it never acts for a person. A question names no plugin: the page
 * sets it to the frame's own, so a frame cannot ask in another plugin's name.
 */
const FrameRequest = Schema.Union([
  Schema.Struct({ type: Schema.Literal('notre.ready') }),
  Schema.Struct({ type: Schema.Literal('notre.invoke'), id: Schema.String, operation: Schema.String, input: Schema.Json }),
  Schema.Struct({
    type: Schema.Literal('notre.ask'),
    id: Schema.String,
    request: DialogRequest.mapFields(fields => ({ ...fields, plugin: Schema.optionalKey(Schema.String) })),
  }),
  Schema.Struct({
    type: Schema.Literal('notre.open'),
    kind: Schema.NonEmptyString,
    params: Schema.Record(Schema.String, Schema.String),
    beside: Schema.optionalKey(Schema.Boolean),
  }),
  /**
   * Keep these view values in the address bar for this panel (a Table | Graph pick). The page decodes `values` again with
   * the frame's own `url` declaration and drops what it does not allow.
   */
  Schema.Struct({ type: Schema.Literal('notre.url'), values: Schema.Record(Schema.String, Schema.String) }),
])

/**
 * What the page sends: its input and theme once the frame loads, the theme again whenever the page repaints, or the
 * answer to one call — the operation's output, or the failure in the words a frame can show and the one step it names.
 */
export const FrameReply = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('notre.init'),
    input: Schema.Record(Schema.String, Schema.String),
    theme: FrameTheme,
    /** The view values the address bar carries for this panel, every declared field filled in; absent when it declares none. */
    url: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
  /** Back or Forward moved the address bar: the panel's view values now. */
  Schema.Struct({ type: Schema.Literal('notre.url'), values: Schema.Record(Schema.String, Schema.String) }),
  Schema.Struct({ type: Schema.Literal('notre.theme'), theme: FrameTheme }),
  Schema.Struct({ type: Schema.Literal('notre.result'), id: Schema.String, ok: Schema.Literal(true), output: Schema.Json }),
  Schema.Struct({
    type: Schema.Literal('notre.result'),
    id: Schema.String,
    ok: Schema.Literal(false),
    error: Schema.Struct({ message: Schema.String, hint: Schema.optionalKey(Schema.String) }),
  }),
  /** The answer to a `notre.ask`: the decision, or why the page could not ask (another question is open, no dialog). */
  Schema.Struct({ type: Schema.Literal('notre.answer'), id: Schema.String, decision: DialogDecision }),
  Schema.Struct({
    type: Schema.Literal('notre.answer'),
    id: Schema.String,
    error: Schema.Struct({ _tag: Schema.String, message: Schema.String, hint: Schema.String }),
  }),
])
export type FrameReply = typeof FrameReply.Type

/** A message a frame sent, when it is one this protocol carries. */
export const decodeFrameRequest = Schema.decodeUnknownOption(FrameRequest)

/** A reply as the frame reads it: encoded once here, so the page never posts a value its own Schema refuses. */
export const encodeFrameReply = Schema.encodeSync(FrameReply)
