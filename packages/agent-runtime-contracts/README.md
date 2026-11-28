# @maocode/agent-runtime-contracts

The external agent runtime contract: what a CLI-backed turn is, the operations that compose it, and the `ExternalProtocol`
port a provider fills. It depends on `@maocode/kernel`, `@maocode/runtime-contracts` and `effect` only, so AI accounts,
the built-in registry and tests import it without loading `@maocode/agent-runtimes` and its five CLIs.

| Entry       | What                                                                                                                                                                                                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.`         | The operations (`agent.external.account`, `agent.external.rateLimits`, `agent.external.accountFailed`, `harness.versionTargets`), the option Schemas, the turn and event types, the errors, the protocol port, `protocolRegistry`, the `agent.osc` kind and its dedupe key. |
| `./testing` | `protocolCases`, the cases any protocol must satisfy, `fakeProtocol` as a starting point, and `ProtocolContractBreach`.                                                                                                                                                     |

## Protocols

A protocol is how the runtime drives one CLI: the binary, the arguments for a turn, what to write to stdin, how to decode
one output line, and optionally a report file and a failure hint.

```ts
import type { ExternalProtocol } from '@maocode/agent-runtime-contracts'

export const myProtocol: ExternalProtocol = { id: 'my-cli', binary: 'my', defaultModel: 'my-model', args, stdin, parseLine }
```

`externalAgentPlugin(definition, { protocols: [myProtocol] })` from `@maocode/agent-runtimes` builds the runtime: one
`agent.run` impl for the definition's agent id, its own `agent.external.<id>` run kind, its `agents.list`/`agents.get`
entry, and the `agent.interrupt`/`agent.steer` policies for it. A runtime names its protocol id in its plugin settings;
`protocolRegistry` resolves it and `UnknownProtocol` names the ids a boot actually loaded when it does not, so a provider
registers itself instead of editing the five built-ins.

## Tests

`protocolCases` are what any protocol must satisfy: a registry resolves it by id, one turn carries the prompt in its
arguments or on stdin, and a line it does not know is no event. `@maocode/agent-runtimes`' own tests run them on the fake
and the five built-ins, and boot a runtime that speaks `fakeProtocol` beside the built-ins.
