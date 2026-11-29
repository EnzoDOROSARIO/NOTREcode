# fleet-lead

The multi-host half of a landing pipeline: the owner writes one config, and this tool answers the four questions a fleet
lead otherwise hardcodes in shell — which hosts exist and what each may run, what is waiting to land, where the next
agent sessions fit, and which argv beams a read-only host's branch home.

It is the versioned form of the lead thread's fleet scripts (`land-one.sh`, `land-queue.sh`, `import-branches.sh`,
`launch-pending.sh`, `relay-*.sh`): the logic is here and the machine names, paths, caps and ssh targets are in the
owner's config file. Nothing in this directory names a machine or a personal path, and no secret is read.

It does **not** land and does **not** start agents. Landing is `node --run land -- <workspace> <tests…>`, which already
proves each step; starting a session is your own agent command, because a Vibe/Claude/Codex launch line carries flags,
accounts and trust state this tool cannot guess.

```sh
node --run fleet -- hosts                     # hosts, caps, gates and where the config came from
node --run fleet -- hosts --json              # the decoded config
node --run fleet -- queue list                # validate the queue file, one line per workspace
node --run fleet -- queue add flash-2 apps/cli/test/chat.test.ts
node --run fleet -- place --need 6 --active alpha=2 --role linux
node --run fleet -- relay gamma flash-2       # print the git argv that beams that branch home
```

Exit codes name the failure class: 2 usage, 3 config, 4 queue, 1 anything unexpected. Run the file directly
(`node tooling/fleet-lead/main.ts …`) when a caller needs those codes: `node --run` reports every non-zero status as 1.

## Config

Resolution order: `--config <file>`, then `MAOCODE_FLEET_CONFIG`, then `~/.config/maocode-fleet/fleet.json`. It never
lives in this repository: [fleet.example.json](fleet.example.json) is a placeholder you copy and fill in.

| Field                                 | Meaning                                                                                         |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `hosts[].name`                        | Lowercase token; also the directory and session name. Names must be unique.                     |
| `hosts[].transport`                   | `local` or `ssh`. `ssh` needs `target`.                                                         |
| `hosts[].target`                      | The ssh alias or `user@host`. Only this tool's relay argv uses it.                              |
| `hosts[].repo`, `.worktrees`, `.logs` | Paths on that machine. Never defaulted.                                                         |
| `hosts[].sessions`                    | How many agent sessions that host may run at once. `0` is refused, not treated as "paused".     |
| `hosts[].roles`                       | Free labels (`heavy`, `linux`, `mac-only`, `read-only-remote`); `place --role` filters on them. |
| `queue`                               | The queue file: one `<workspace> [test paths…]` per line.                                       |
| `gates`                               | The commands a land must pass, cheapest first. An empty list is refused.                        |
| `branchPrefixes`                      | Prefixes an executor branch carries (`agent-`, `fix-`). Informational for now.                  |
| `relaySkip`                           | Branch prefixes a read-only host keeps local, so `relay` never beams them.                      |
| `maxTurns`                            | The turn cap to pass to your agent command.                                                     |

Unknown fields are refused, so a typo (`session` for `sessions`) fails at load instead of silently limiting nothing.

## Pipeline

```
orders ──▶ session per order (your agent command, placed with `fleet place`)
             │
             ▼
        branch on origin ──▶ `fleet queue add` / `queue list`
             │                    │
             │                    ▼
             │            `node --run land -- <workspace> <tests…>` per line
             │                    │
             ▼                    ▼
   `fleet relay <host> <branch>`   main@origin
```

1. **Plan → orders.** A read-only planner writes mechanical orders; each order gets one executor session in its own
   workspace. `place` says which host has room, given the live counts you pass in.
2. **Discovery → queue.** Any branch with new commits above `main@origin` becomes one queue line. A workspace appears at
   most once: a duplicate line is a double land of the same commits, which `queue list` refuses.
3. **Land.** One line at a time through `node --run land`, which rebases, gates and pushes, and proves the push.
4. **Repair.** A failed verdict becomes a fix brief; the fixed branch re-enters the queue when its tip moves.
5. **Relay.** A host whose deploy key is read-only never pushes; `relay` prints the fetch-into-a-staging-ref and
   force-push argv the coordinating machine runs instead.

The cadence is yours: a LaunchAgent, a cron entry or a loop. This tool only answers questions, so a wrong schedule
cannot corrupt a queue.

## Secrets

No secret is read or printed. If your agent launch line needs an API key, it comes from the environment you set on that
host; name it in your own wrapper, never in `fleet.json` and never in a command this tool prints. A config committed by
mistake leaks paths, which is why the default path is outside the repository.

## What this does not cover

1. Reading live session counts. `place` takes them as input (`--active host=n`) so the caller owns how a count is read —
   a tmux listing, `ps`, or a remote command.
2. Importing branches from origin. `queue add` is explicit; a discovery loop is your scheduler's job, and doing it here
   would make this tool push.
3. Per-host gate differences. The gate list is one list; a host that cannot run one names it in its own wrapper script.
4. Killing or restarting sessions, and their trust/approval state. Those belong to the agent CLI.

## Tests

`pnpm exec vitest run tooling/fleet-lead` covers the config rules (unique names, safe tokens, caps, ssh target, refused
unknown fields), the queue file (comments, duplicate workspace, re-queue ordering), placement (caps, roles, ties,
unplaced work, unknown host counts) and the relay argv (staging ref, skipped prefixes, local host). The CLI itself is
not spawned by a test: it only wires these functions to `Stdio`.
