import { Option, Schema } from 'effect'
import type { ExternalEvent, ExternalProtocol } from './contracts.ts'
import { protocolRegistry } from './protocols.ts'

/**
 * A protocol with no CLI behind it, for a test that proves the registry resolves a provider this repository does not
 * ship: one JSON line per event, the prompt as an argument. Copy it as the starting point for a real CLI's adapter.
 */
export const fakeProtocol: ExternalProtocol = {
  id: 'fake-cli',
  binary: 'fake-cli',
  defaultModel: 'fake-model',
  args: input => ['--prompt', input.prompt, ...(input.sessionId === null ? [] : ['--resume', input.sessionId])],
  stdin: () => null,
  parseLine: line =>
    Option.map(
      Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ session: Schema.optionalKey(Schema.String), text: Schema.optionalKey(Schema.String) })))(
        line,
      ),
      decoded => [
        ...(decoded.session === undefined ? [] : [{ _tag: 'Session', sessionId: decoded.session } satisfies ExternalEvent]),
        ...(decoded.text === undefined ? [] : [{ _tag: 'Text', text: decoded.text } satisfies ExternalEvent]),
      ],
    ),
}

/** One thing every protocol must do for the runtime that drives it: `ok`, and what it observed. */
export interface ProtocolCase {
  readonly name: string
  readonly verify: (protocol: ExternalProtocol) => { readonly ok: boolean; readonly observed: Schema.Json }
}

/**
 * What any `ExternalProtocol` must satisfy, whatever CLI it speaks: a registry resolves it by id, one turn carries the
 * prompt in its arguments or on stdin, and a line it does not know is not an event. A third-party adapter runs these
 * before wiring its CLI in; `@maocode/agent-runtimes` is the runtime that then drives it.
 */
export const protocolCases: ReadonlyArray<ProtocolCase> = [
  {
    name: 'a registry resolves it by its id',
    verify: protocol => {
      const registry = protocolRegistry([protocol])
      return {
        ok: Option.isSome(registry.of(protocol.id)) && Option.isNone(registry.of('not-a-protocol')),
        observed: { id: protocol.id, known: registry.known() },
      }
    },
  },
  {
    name: 'one turn carries the prompt in its arguments or on stdin',
    verify: protocol => {
      const args = protocol.args({ prompt: 'hello', sessionId: null, fullAccess: false })
      const stdin = protocol.stdin('hello')
      return {
        ok: args.includes('hello') || (stdin !== null && stdin.includes('hello')),
        observed: { args, stdin },
      }
    },
  },
  {
    name: 'a line it does not know is no event',
    verify: protocol => ({
      ok: Option.isNone(protocol.parseLine('not json at all')) && Option.isNone(protocol.parseLine('')),
      observed: { binary: protocol.binary, defaultModel: protocol.defaultModel },
    }),
  },
]
