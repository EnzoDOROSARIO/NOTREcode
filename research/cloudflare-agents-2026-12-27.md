# Agents on Cloudflare: a loop in a Worker, or real CLIs in a Sandbox, 2026-12-27

**Recommendation: a small A first, then B, with one real task in B before A grows.** A is NOTREcode's own agent loop in a
Durable Object, calling any model that speaks the OpenAI chat protocol. B is a Cloudflare Sandbox, a Linux machine for one
task, with git, node and an agent CLI. Changing code and running its tests needs B; A alone cannot do it.

A goes first because it is small: the loop already runs one turn in local workerd unchanged. B also needs what A's first
step builds: the deployment, storage, pairing, stopping and alarms. A's loop itself is used in B only when our agent, not a
CLI, sends the commands; Cloudflare documents both shapes. Neither may become required: both stay plugins and deployment
choices.

## What each can do

|                        | A: loop in a Durable Object                                                                                                                 | B: CLI in a Sandbox                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Runs                   | our loop; tools that are HTTP calls or database reads                                                                                       | git, node, a shell, an agent CLI                                                                    |
| Files                  | none on disk; a repository only through its host's API                                                                                      | a real checkout, lost when the machine stops unless saved                                           |
| Good for               | triage, questions, reviews, research, plans, a small commit that CI then checks                                                             | changing code and running its tests                                                                 |
| Models                 | Workers AI, AI Gateway, Mistral, any OpenAI-compatible address                                                                              | what the CLI accepts, through a gateway, by API key                                                 |
| Subscriptions          | never                                                                                                                                       | not planned (below)                                                                                 |
| Long turns             | waiting uses no CPU time but the awake time is billed; one outside call holds the object awake up to 15 minutes; it can restart at any time | runs while its controller is active or its timeout (at most 6 h) lasts; it can stop without warning |
| Stop                   | our run is cancelled and its model request aborted                                                                                          | end the CLI, save the work, then `destroy()`; destroying alone is immediate and saves nothing       |
| Resume                 | designed to go on from the last stored step, not yet tried in workerd; a model call cut in the middle is paid for again                     | files from a snapshot (public beta, kept 30 days); processes do not come back                       |
| Machine, per hour      | about $0.006 awake, nothing asleep                                                                                                          | about $0.04 idle to $0.07 busy (`standard-1`: half a CPU, 4 GiB)                                    |
| Machine, 5-minute turn | about $0.0005                                                                                                                               | about $0.003 to $0.006                                                                              |
| Fixed                  | Workers Paid, $5 a month (the free plan's 10 ms of CPU per request is probably too little; not measured)                                    | Workers Paid is required                                                                            |

The model costs more than the machine in both. An invented example, not a typical turn: a cheap model and 20 model calls, 600,000 input
tokens 90 % cached, 10,000 output tokens, on `deepseek-v4.1-flash` through Workers AI: about $0.03. Machine prices
are list prices before the included amounts, and leave out requests, database rows and traffic.

## One provider layer

`openAiCompatibleProvider({ id, baseUrl, catalog })` in `@notrecode/models` already is that layer; Mistral, DeepSeek and
OpenRouter are uses of it. Workers AI and AI Gateway both document an OpenAI-compatible chat address, so each should be
configuration: an address, a key by reference, model names. Not tried against either yet. AI Gateway's older `/compat`
address is deprecated for ordinary calls; use the REST address it names. A Workers AI binding would avoid the key but would
be a Cloudflare-only path: leave it out until it proves worth it.

## Keys and sign-ins

1. API keys only, one made for this use, with a spending limit at the provider, stored as a deployment secret. The owner's
   own tokens never go to a Worker.
2. In B the key stays outside the machine: the sandbox starts without internet, and its controller adds the key to the few
   addresses it lets through. Every process in a sandbox can read whatever is inside it, and file permissions do not help.
3. Claude, Codex and Vibe subscriptions are out: Cloudflare's own Claude Code and Codex guides use a gateway and API
   credentials. Only a person signing in inside the sandbox, where the provider allows it, could change that.

## How a thread chooses it

"Runs on" in a new thread already lists paired servers and fleet machines. A should appear there as one more server, and B
as one more machine that `compute` creates on demand. No new picker.

**A cannot be paired yet.** Pairing needs a WebSocket, a one-time code, the owner's identity and the operations a thread
page reads. The Worker profile answers plain HTTP calls to six thread operations, as a service. Closing that gap is part of step 1.

Before the person confirms, the choice says:

1. where it runs, which model, and that an **API key** pays, not a subscription;
2. what is missing: "No shell or files" for A; "Uncommitted changes are not included" for B;
3. the limits that stop it: model calls, spend and time;
4. where the history is stored.

A thread moves only between turns, and code moves as a pushed branch.

## Order of work

1. **A, a chat without files:** the loop as an opt-in of the deploy profile; pairing; required limits on calls, spend and
   time, since the loop has no call limit by default; an alarm that takes up a run after a restart.
2. **A, proven to recover:** stop the object in the middle of a model call and of a tool call. A read may run again; a write whose
   result is unknown is not repeated and is reported.
3. **B, one real task:** clone, change, test and push one repository in a sandbox. Measure the start, the cost and what a
   sudden stop loses. This decides how far B goes. It needs addresses let through for the git host and the package registry,
   and a git credential added outside the machine, like the model key.
4. **Then the better one of:** repository tools for A through the git host's API (triage, reviews, research), or a Cloudflare
   adapter for `compute`: one machine per task, a short idle timeout, an absolute deadline, an alarm that destroys it, and the
   work pushed or saved before it stops.

If nobody wants a thread without a shell, do step 3 right after pairing and limits.

## The proof

`deploy/test/agent-turn.system.test.ts`: the unchanged `runs`, `models` and `agent-loop` plugins answer one turn without
tools in a Durable Object under local workerd, against a fake model server. It checks the single request, its key, that no
tool is offered, the stored answer, and that a second start on the same database reads that answer without a new request.
The bundle is 1.75 MB, minified. Three Node modules remain in it (`node:fs/promises`, `node:os`, `node:zlib`),
which Workers provide by default for compatibility dates from 2026-08-04; an older date needs `nodejs_compat`.

It does not prove: anything on Cloudflare itself, start-up time or CPU use there, a restart during a turn, stopping, tools,
or a real provider.

## Who said what

| Finding                                                     | Source                                                                                                     | How known        | Ours today                 | Verdict                        |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------- | -------------------------- | ------------------------------ |
| Store each step before and after the call; resume from it   | [Agents SDK fibers](https://developers.cloudflare.com/agents/api-reference/durable-execution/), both seats | read 2026-12-27  | `runs` keeps steps durably | keep ours                      |
| Expect restarts 1–2 times a day, which cut the model stream | the same page                                                                                              | read             | not tried in workerd       | step 2                         |
| One object per task controls the machine                    | [Sandbox lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/)                           | read             | `compute` adapters         | adapt                          |
| A busy process does not keep a sandbox alive; an alarm must | the same page                                                                                              | read             | none                       | steps 3 and 4                  |
| Keys are added outside the sandbox                          | [Sandbox security](https://developers.cloudflare.com/sandbox/concepts/security/)                           | read             | keys are references        | adopt                          |
| Ready runners for Claude Code, Codex, OpenCode and Pi       | [Coding agents](https://developers.cloudflare.com/sandbox/coding-agents/)                                  | read             | our CLI wrappers           | adapt                          |
| Use Cloudflare's agent SDK for the loop                     | the same documents                                                                                         | read             | our loop runs as it is     | reject: a second plugin system |
| Hand work over as a pushed branch                           | Claude Code on the web, named by both seats                                                                | seats' knowledge | workspaces are branches    | adopt                          |
| Paying exactly once for a model call is impossible          | both seats                                                                                                 | reasoning        | a cut call is repeated     | say so                         |

Prices and limits, read 2026-12-27: [Containers](https://developers.cloudflare.com/containers/platform/pricing/),
[Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/),
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/),
[AI Gateway](https://developers.cloudflare.com/ai-gateway/reference/pricing/).

## Couldn't check

1. Which tasks the owner wants there, and how many of them need a shell.
2. How long a sandbox takes to start, and how long a snapshot of a large repository takes.
3. What snapshots cost after the beta.
4. Workers AI and AI Gateway with our provider layer, and how much CPU time a turn uses on Cloudflare.

Two Claude models answered the neutral question and then reviewed this page (6/10 each). That is an outside read, not a
council of several providers. Their review moved the first sandbox task ahead of A's repository tools and brought the
pairing gap to light.
