import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'

/** An operation's own typed failure, with the hint an agent needs to recover from it. */
export class NoteMissing extends Schema.TaggedError<NoteMissing>()('NoteMissing', {
  note: Schema.String,
  hint: Schema.String,
}) {}

export const obviousFail = defineOperation({
  id: 'obvious.fail',
  kind: 'query',
  description: 'Fails with a typed error that carries a next step.',
  input: Schema.Struct({ note: Schema.String }),
  output: Schema.String,
  error: NoteMissing,
})

export const obviousDeny = defineOperation({
  id: 'obvious.deny',
  kind: 'query',
  description: 'A tool an MCP caller may not call.',
  input: Schema.Struct({}),
  output: Schema.String,
})

const denied = 'Run it yourself from a terminal: `notre ops run obvious.deny`.'
const missing = 'Add the note first: `notre tool obvious.add note=<text>`.'

/** Three failures an MCP agent meets, each with its own recovery path: a hinted failure, a denied call, an invalid input. */
export const obviousPlugin = definePlugin({
  id: 'obvious',
  version: '1.0.0',
  operations: [obviousFail, obviousDeny],
  setup: Effect.succeed([
    contribute(obviousFail).impl({
      name: 'missing',
      run: input => Effect.fail(new NoteMissing({ note: input.note, hint: missing })),
    }),
    contribute(obviousDeny).impl({ name: 'never', run: () => Effect.succeed('denied') }),
    contribute(obviousDeny).admit({
      name: 'mcp-denied',
      match: { participant: 'mcp' },
      guard: () => Effect.succeed(Verdict.deny(denied)),
    }),
    exposeTools({
      name: 'obvious',
      entries: [
        { _tag: 'Tool', operation: 'obvious.fail' },
        { _tag: 'Tool', operation: 'obvious.deny' },
      ],
    }),
  ]),
})
