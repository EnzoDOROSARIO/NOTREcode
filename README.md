# maocode

The best coding and multi-agent harness we can build, on top of a platform where **every piece of behavior is a plugin-defined, overridable operation**.

The same application model has to work at both ends:

1. A tiny local CLI that boots in under 200 ms, needs no server, database service or network, and feels like Pi.
2. A federated network where humans and agents collaborate across independently run installations, automate work, and share compute and model capacity.

## What we want

1. **Everything is an operation.** Any function that could be seen as business logic (listing threads, creating one, invoking a model, running a tool, running tests) goes through a typed operation. Plugins and configuration can replace it, guard it, decorate it or observe it, without callers changing. The UI, the CLI, agents, automations and remote peers all invoke the same configured behavior.
2. **Everything is a plugin.** The agent loop, sessions, memory, storage, durability, VCS isolation, multiplayer, the CLI and the web UI are all replaceable plugins on the same public API as third-party code.
3. **Durable by default where it matters.** Runs survive crashes, restarts and lost workers, and resume without repeating committed side effects.
4. **Multiplayer from day 1.** Humans, agents, bots, webhooks and MCP callers are all participants in the same threads.
5. **Federated, not centralized.** Independent installations share selected threads, agents and workers without a global authority.
6. **Distributed when it is faster.** A run can edit on one machine and shard tests across others, and stays local when that is quicker.
7. **Cheap to run anywhere.** Zero services locally; VPS, AWS and Cloudflare Durable Objects through Alchemy.
8. **Resource sharing as plugins.** Compute pools, model capacity pools and optional reciprocity.

## How, briefly

1. TypeScript with Effect exposed directly to plugins; contracts are Effect Schema so they serialize across processes, machines and languages (WASM and Lua later).
2. Operations compose in fixed phases (`admit → prepare → around → impl → finalize → observe`). Order comes from declared constraints, never load order; conflicting replacements are errors; `explain` shows why a plan looks the way it does. An operation nobody extends costs one lookup.
3. Plugins reload as whole generations: the new one is built and validated before the old one is closed, and durable runs keep the behavior they started with.
4. Per-resource authority with self-certifying identities instead of a central server.
5. Foldkit for the web UI; the best parts of [dshfiles](https://github.com/astahmer/dshfiles) are reused; best-effort DSH compatibility plus a migration skill.

Details, statuses and open questions live in [plans/](<plans/README.md>). Proofs of concept live in [poc/](<poc/README.md>).

## Toolchain

pnpm 12, Node 24, TypeScript 7, Effect 4, oxlint + oxfmt, tsrs for type checking. Versions are pinned exactly.

## License

[MIT](<LICENSE>)
