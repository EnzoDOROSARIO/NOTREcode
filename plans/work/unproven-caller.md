# A command that proves nothing is not the owner

Status: `PREFERRED` 2026-12-25, ready and not started. The orchestrator (thread:ae2be877-ed41-4a45-a3a9-e7aab9a6eb46) chose this first
slice; it starts after the run with 20 agents and the repairs of the server's stops. Work item ^agntkn8q in [disk-writes](disk-writes.md),
from ask `76kk9r3v`. Read from the code of `db110f5c6994`; nothing here was run.

Today a `notre` command counts as the owner unless its shell carries an agent's names. An agent that loses them, by accident or because
its program is older than the names, can approve, answer and write as the owner. This slice turns the default round and brings in the run
token of `keep/l-agent-cli-identity-3` (439ff703c342).

It stops accidents. It does not stop an agent that means to pass for the owner: that needs a proof an agent cannot repeat and the owner's
token out of its reach, which are the owner's decision.

## Who a command counts as

The first line that fits decides. The rule is the same with and without `--remote`.

| What the command shows | Counts as |
| --- | --- |
| A run token that fits its run or thread | that agent, in its thread |
| A run token that does not fit, or an agent's name without a token | refused, with the reason |
| No name and no token, in a terminal, and no agent program or keeper among its parent processes | the owner, provisionally |
| Anything else | `agent:unknown`, on behalf of the owner, in no thread |

- **The third line is needed.** Without it the owner's own terminal would lose `approve`, `questions answer` and the approval mode until
  the real proof exists. All 29 agent programs looked at on the owner's Mac have no terminal. An agent can make one for itself, so this is
  a sign and not a proof.
- **The kind is `agent`, not `service`.** An operation marked `personOnly` refuses both (^apm5pers), but older guards look for `agent` alone.
- **The server decides the same way.** A call with the owner's token that says nothing about its caller becomes `agent:unknown`. The
  signed-in page and the terminal page have their own session and stay the owner. The command says which line it fits; the server cannot
  check the third one.
- **The MCP address of agents is a second door** (`x-notrecode-forwarded-caller`). What it does with a call that names nobody was not
  read. It gets the same rule and the same test.

## What an unknown caller may do

- **Read:** everything an agent may read today. Secret values stay owner-only.
- **Change:** what a named agent may change from a shell, recorded as `agent:unknown`. It has no thread, so an operation that means "this
  thread" asks for one by name.
- **Not:** what only a person may do. That is every operation marked `ownerOnly` (`guards.approve`, `approvals.setMode`,
  `secrets.reveal`, `leftovers.land` and others), and every guard that asks for a person: approve a run, answer a question, decide a plan
  gate, approve a hook or a composition, sign in to an MCP server, change `approvals.mode`, `trust.default` or `trust.reaskOnChange`.
- **The refusal** says that the command could not tell who runs it, and names one next step: run it in your own terminal, or decide in the page.

## Ways round it that exist today

Written down on 2026-12-25 with the repair ^apm5pers, which decides by the caller's kind and so rests on this plan:

- A command started without the agent's names (`NOTRE_THREAD_ID` unset), or on another `NOTRE_HOME`, counts as a person
  (`apps/cli/src/turn-claim.ts`). Step B (17033a923e50) does not close it: it proves the server to the command, not the caller to the
  server. The rule in the table above does, for accidents.
- Letting someone in: `web.login`, `devices.pair`, `devices.confirm` and `pairing.decide` make a session that acts as a person. An agent
  that may call them could use one. They need the mark or a reason why not, decided with this plan because the owner pairs devices with them.

## Services and the fleet

| Caller | What it starts | What it needs |
| --- | --- | --- |
| cachyos, `notrecode-serve.service` | `notre serve` | nothing: a server is nobody's command (`takesRuns`) |
| m1, launchd `notre-fleet-worker` | `notre plugins enable fleet`, then `notre worker join` | nothing new: enabling is not reserved for a person, and the worker joins with its own credential |
| cachyos, `notre-fleet-worker.service` | the same script by name; its text was read on the Mac's copy only | the same |
| Hetzner machines, `notrecode-worker.service` | the worker command with a token from a root-only file | nothing new |
| Triggers and plans inside the server | operations, no command | nothing: they act under their own names |

No service found needs a person's right, so none gets a proof. A script of the owner's that does need one gets a setting,
`identity.unproven: agent | person` (default `agent`), which only a person changes. An agent can still edit the file; that belongs to the
later step. Not checked: scripts on the fleet hosts outside `~/fleet/*.sh`, `~/fleet/scratch/*.sh` and `~/fleet/bin`, and git hooks.

## Tests

Red on today's code, green after:

1. A command without names and without a terminal cannot approve a run, answer a question, change `approvals.mode` or send in the owner's
   name; in its own process and with `--remote`. Extends `apps/cli/test/remote-agent-caller.test.ts` and `turn-caller.test.ts`.
2. The same with a terminal, but started below a process that is a keeper.
3. An agent's name without a run token is refused.
4. A call to the server with the owner's token and no word about the caller is `agent:unknown`, over HTTP, socket and MCP.

Green before and after, so nobody loses a right: the owner in a terminal does all of 1; the signed-in page does; a worker joins; `notre
serve` starts and takes over from a service; an unknown caller reads and changes ordinary things.

Tests that break and have to move: a test has no terminal, so every one that acts as the owner turns red. 312 test files start the CLI
through `@notrecode/cli-testing`; a word search finds 43 that touch approvals, answers, goals, trust or `--remote`. That is where to look,
not a count of reds. Repair it once in the helper: a scratch home is written with `identity.unproven: person`, and the tests above switch
it off. The first run on the fleet gives the real list.

## Order

- [ ] 1. The rule and the red tests for a command in its own process, with the setting and the test helper (from 76kk9r3v) ^npxvc2d4 state:open owner:agent #internal
- [ ] 2. The same on the server: HTTP, socket and MCP (from 76kk9r3v) ^npxvs3e5 state:open owner:agent #internal
- [ ] 3. The run token of `keep/l-agent-cli-identity-3`, without its change to how the chat draws mail, which gets its own line. It conflicted with main in 12 files on 24 December (from 76kk9r3v) ^npxvt4f6 state:open owner:agent #internal
- [ ] Operations kept for a person share one check of who calls, instead of one each; the visual review has the first (`reviewerCalling` in `plugins/agent-loop/src/questions.ts`). It waits because it belongs with the first slice above; it starts with ^npxvc2d4 ^pnstp7wk state:open owner:agent #internal

1 and 2 go live together: between them a command would be refused in one way and allowed in the other. Until 3 is live, line two of the
table does not apply and the names count as they do today. Agent programs that run while 3 goes live have no token: they keep their names'
standing until they end, and never become the owner.

## Decide before building

Whether a command of the owner's behind a pipe or in an editor's task still finds a terminal. If not, the setting is the way out, and the
refusal has to name it.
