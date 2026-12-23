# What a connected machine does by default (2026-12-24)

Need: a person adds a second machine and expects work to go there. A contributor asked "does it by default not use my fleet?".
Method: a neutral question to two agents (Vibe, Claude Code), neither shown our design. One round; our own proposal has not been put back to them, so the points where they disagree are marked.

## What NOTREcode does today

- `tests.run` lets the planner choose: here or on workers, whichever it estimates is faster.
- `fleet.run` picks a worker when one is eligible and runs here otherwise.
- An agent's ordinary shell command (`pnpm test`) never leaves the server's machine. Most work is that, so a connected machine looks unused. Until 2026-12-24 the page did not say so.
- A worker gets the workspace without `node_modules` and `.git`, in a folder deleted after the run. `pnpm test` there would need an install first, every time.

## What the leaders do

| Product                   | Rule taken                                                         | Not taken                               |
| ------------------------- | ------------------------------------------------------------------ | --------------------------------------- |
| Bazel remote execution    | remote by kind of action, an opt-out per target (`no-remote-exec`) | racing both sides: doubles side effects |
| Icecream                  | your own computer wins when it is free and nearly as fast          | a separate monitor app                  |
| Nix remote builders       | match the system and the tools before sending                      | a configuration file                    |
| GitHub runners (recall)   | Idle, Active, Offline and labels                                   | queueing without a reason               |
| Buildkite queues (recall) | a named queue is never silently replaced                           | per-step configuration                  |

Sources: https://bazel.build/remote/dynamic, https://bazel.build/reference/be/common-definitions, https://github.com/icecc/icecream, https://nix.dev/manual/nix/latest/advanced-topics/distributed-builds.html

## Proposal

1. Automatic once a machine is connected: recognised tests, type checks and lint, when the estimate, copying included, is shorter than here. Recognised means the whole command parses to a known runner or an approved project script; anything else is local.
2. On request, or "always" per project: builds and other scripts. (The two answers disagree on builds; start with the smaller set, because a build's output has to come back.)
3. Never: the agents themselves, edits, git writes, installs, deploys, anything that needs a login.
4. Fall back here only when the command never started, and say why: "Ran here: old-desktop is offline since 14:02." A connection lost midway is reported, not rerun. A machine asked for by name is never replaced.
5. Every result names its machine and the reason.
6. A machine with allowed hours starts as "Only when asked".

## Order

1. Now: one line on the Fleet page that says what goes there today and how to send work.
2. The warm project folder on a worker (the speed work): without it rule 1 is slower than running here for most commands.
3. Then rule 1, off until its numbers show it pays (AGENTS.md, Writing plugins 1), with a proof run after connecting: "Same result. Here 71 s, old-desktop 38 s."
