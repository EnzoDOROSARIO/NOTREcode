import { Option, Schema } from 'effect'
import type { Command } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import type { Body } from './registry.ts'

/** What a hosted body's `render` is given: its checked State and decoded Input, and how to place itself. */
export interface RenderOptions<State, Message, Input, ParentMessage> {
  readonly state: State
  readonly input: Input
  readonly slotId: string
  readonly h: HtmlBuilder<ParentMessage>
  readonly wrap: (message: Message) => ParentMessage
}

/**
 * A body the workbench hosts: its own State per instance (persisted with the layout), its Messages, `update` and
 * view. `Input` is the instance's params (a panel) or what the slot passes (a slot item). `render` places the view
 * with `h.submodel` (`options.h.submodel({ slotId, view, model: state, viewInputs: input, toParentMessage: wrap })`),
 * so its Messages route back to this body.
 */
export interface HostedBody<State, Message, Input, R = never> {
  readonly State: Schema.Codec<State, unknown>
  readonly Message: Schema.Codec<Message, unknown>
  readonly Input: Schema.Codec<Input, unknown>
  readonly init: (input: Input) => State
  readonly update: (
    state: State,
    message: Message,
    input: Input,
  ) => { readonly model: State; readonly commands?: ReadonlyArray<Command.Command<Message, never, R>> }
  readonly render: <ParentMessage>(options: RenderOptions<State, Message, Input, ParentMessage>) => Html
}

/** Closes a typed body over its Schemas: every value crossing into it is checked, so a stale or foreign value is refused, not trusted. */
export const hosted = <State, Message, Input, R = never>(body: HostedBody<State, Message, Input, R>): Body<R> => {
  const isState = Schema.is(body.State)
  const isMessage = Schema.is(body.Message)
  const decodeInput = Schema.decodeUnknownOption(body.Input)
  const decodeState = Schema.decodeUnknownOption(body.State)
  const encodeState = Schema.encodeUnknownOption(body.State)
  const isJson = Schema.is(Schema.Json)
  return {
    init: input => Option.map(decodeInput(input), body.init),
    decodeState,
    encodeState: state => Option.filter(encodeState(state), isJson),
    update: (state, message, input) => {
      if (!isState(state) || !isMessage(message)) return Option.none()
      return Option.map(decodeInput(input), decoded => {
        const next = body.update(state, message, decoded)
        return { state: next.model, commands: next.commands ?? [] }
      })
    },
    view: options => {
      const input = decodeInput(options.input)
      if (!isState(options.state) || Option.isNone(input)) return null
      return body.render({ state: options.state, input: input.value, slotId: options.slotId, h: options.h, wrap: options.wrap })
    },
  }
}
