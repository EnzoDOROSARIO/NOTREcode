import { Option, Schema } from 'effect'
import { type ExternalEvent, type ExternalProtocol, UnknownProtocol } from './contracts.ts'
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

/**
 * The executable `fakeProtocol` stands for, so a test outside this package can spawn the very protocol a provider
 * copies instead of describing it. A test that only checks the cases reads it from here and spawns nothing.
 */
export const fakeProtocolCli = new URL('../test/fixtures/fake-protocol-cli.mjs', import.meta.url)

/** One thing every protocol must do for the runtime that drives it: `ok`, and what it observed. */
export interface ProtocolCase {
  readonly name: string
  readonly verify: (protocol: ExternalProtocol) => { readonly ok: boolean; readonly observed: Schema.Json }
}

/**
 * What any `ExternalProtocol` must satisfy, whatever CLI it speaks: a registry resolves it by id and refuses an id
 * nothing registered by name, one turn carries the prompt in its arguments or on stdin (or only on the session it
 * declares), and a line it does not know is
 * not an event. A third-party adapter runs these before wiring its CLI in; `@notrecode/agent-runtimes` is the runtime
 * that then drives it.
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
    name: 'one turn carries the prompt in its arguments or on stdin, or only on the session it declares',
    verify: protocol => {
      const args = protocol.args({ prompt: 'hello', sessionId: null, fullAccess: false })
      const stdin = protocol.stdin('hello')
      const carried = args.includes('hello') || (stdin !== null && stdin.includes('hello'))
      // A session protocol sends the prompt as a request on the running server: it must not also start a process with it.
      return {
        ok: protocol.promptOnSession === true ? !carried : carried,
        observed: { args, stdin, promptOnSession: protocol.promptOnSession ?? false },
      }
    },
  },
  {
    name: 'an id nothing registered is refused by name, with the ids it did load',
    verify: protocol => {
      const registry = protocolRegistry([protocol])
      const missing = 'not-a-protocol'
      // What a boot raises instead of a silent `None`: the id it could not resolve and the ids it did load, so the
      // message names the alternatives.
      const refused = new UnknownProtocol({
        protocol: missing,
        known: registry.known(),
        hint: `No protocol is registered under "${missing}"; this boot loaded ${registry.known().join(', ')}.`,
      })
      return {
        ok:
          Option.isNone(registry.of(missing)) &&
          refused._tag === 'UnknownProtocol' &&
          refused.protocol === missing &&
          refused.known.includes(protocol.id) &&
          !refused.known.includes(missing),
        observed: { id: protocol.id, refused: { protocol: refused.protocol, tag: refused._tag } },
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
