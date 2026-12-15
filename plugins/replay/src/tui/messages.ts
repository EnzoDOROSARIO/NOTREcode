import type { TuiLoopMessage } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'

/**
 * The messages a recording may inject: what the user did — a key, a paste, a click, a resize, the input closing — and
 * never what an operation answered. An answer is a witness (`witness` records), checked against the run and never
 * dispatched a second time, so the archive can never make the UI act on value it produced itself (plan 3.1.2).
 *
 * A decoded event is recorded, not the raw stdin bytes: the byte decoder (`input/raw.ts`, `input/keys.ts`) has its own
 * tests, and a replay that decoded bytes again could resolve a different event from the same bytes. The click's cell is
 * recorded as the cell the user hit, and the fold resolves it against the frame *that run* had drawn (plan 3.1.4), so a
 * recording of a layout change cannot silently click something else.
 */
const KeyPress = Schema.Struct({ id: Schema.String, text: Schema.String })

const InjectedEvent = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('Key'), key: KeyPress }),
  Schema.Struct({ _tag: Schema.Literal('Paste'), text: Schema.String }),
  Schema.Struct({
    _tag: Schema.Literal('Mouse'),
    action: Schema.Literals(['press', 'release', 'drag', 'wheel-up', 'wheel-down']),
    x: Schema.Int,
    y: Schema.Int,
  }),
])
type InjectedEvent = typeof InjectedEvent.Type

export const InjectedMessage = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('Input'), event: InjectedEvent }),
  Schema.Struct({ _tag: Schema.Literal('Resized'), width: Schema.Int, height: Schema.Int }),
  Schema.Struct({ _tag: Schema.Literal('InputEnded') }),
])
export type InjectedMessage = typeof InjectedMessage.Type

/** Whether the loop queued this message because of what the user did: recorded as `ui-input`, injected on replay. */
export const isInjected = (msg: TuiLoopMessage): msg is InjectedMessage => msg._tag === 'Input' || msg._tag === 'Resized' || msg._tag === 'InputEnded'
