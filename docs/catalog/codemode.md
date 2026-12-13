---
readme: plugins/codemode/README.md
---

Code mode: the model writes one TypeScript program against a typed API of its tools, run in a sandbox; every call still goes through guards and approvals. Off by default.

## Use cases

1. **Cut tokens on multi-step tool use**: one program replaces ten tool calls and their round trips.
2. **Try it per agent**: `codemode.toolMode` picks tools, code mode or both.
3. **Keep the guards on generated code**: the program runs in a sandbox, and every tool call it makes still goes through guards and approvals.

## Key settings

1. `codemode.toolMode`: how agents call tools: plain tools, code mode, or both.
