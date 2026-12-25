# secret-sharing

Share a `secret:ALIAS` with another of the owner's machines for one kind of run. Design and decisions:
`plans/work/secret-sharing-plan.md`. Off by default; enable it on the owner machine and on the worker.

## How it works

1. A grant is secret × machine × scope. The machine is the other installation's key (`did:key:…`, `notre federation id`
   on that machine), or `fleet:<worker>` for a fleet worker, which its join credential vouches for; the scope is the run
   kind (`bridge`, `fleet`, `agent`, a plugin id).
2. Anyone may propose a grant (`secrets.grants.propose`); it waits as `proposed`. Only a person who owns the
   installation approves it (`secrets.grants.approve`): an agent is refused with the command the person runs.
3. The worker runs `notre secrets run --owner <url> --scope bridge --secrets '[{"secret":"DISCORD_TOKEN"}]' --command
   '["node","bridge.js"]'`. It makes an X25519 key for this run only, asks `secrets.share.resolve` over `peers.ask` (a
   request signed by its installation key), and gets one lease and one envelope per secret, sealed to that key with
   drop's sealing (X25519, HKDF-SHA-256, AES-256-GCM). Federation's answer redaction never sees a value.
4. The owner checks, per secret: an active grant for that secret, the machine that signed the request, and the scope;
   and that the run is rooted at one of `secret-sharing.owners`. A refusal names the command that proposes the grant.
5. The values live in the worker's memory and the program's environment only; stdout and stderr pass through a masker
   that replaces every known value with `[redacted:ALIAS]`, also when a value is split across chunks.
6. While the program runs, the worker checks its lease every `leaseCheckMs`; a revoked grant ends its leases and the
   program is stopped. An unreachable owner does not end a lease.
7. An unreachable owner is waited for (`waiting for owner machine`, every `retryMs`, up to `waitMs`); nothing is cached.
8. A long-lived service reads its own `secret:ALIAS` references the same way: `secret-sharing.ownerMachine { url,
   secrets: ["DISCORD_BOT_TOKEN"] }` adds a read-only `owner-machine` store, last in the lookup order, that holds only
   the listed aliases. Each read makes its own key and asks under scope `bridge` (`ownerMachine.scope`); a missing grant
   or an unreachable owner fails that read with the owner's hint, and no value is kept.

## Operations

| Operation                | Kind     | Who                                                                  |
| ------------------------ | -------- | -------------------------------------------------------------------- |
| `secrets.grants.list`    | query    | owner machine                                                        |
| `secrets.grants.propose` | mutation | anyone; waits for a person                                           |
| `secrets.grants.approve` | mutation | a person who owns the installation                                   |
| `secrets.grants.revoke`  | mutation | a person; without `confirm: true` it previews                        |
| `secrets.audit`          | query    | owner machine: one row per secret asked for, never the value         |
| `secrets.machines`       | query    | owner machine: fleet workers and federation peers to pick from       |
| `secrets.share.resolve`  | mutation | internal, peer-facing (federation allowlist)                         |
| `secrets.share.lease`    | query    | internal, peer-facing                                                |
| `secrets.run`            | mutation | this machine: run one program with shared secrets in its env, masked |
| `secrets.request`        | mutation | this machine: one HTTPS request with a holder's key                  |
| `secrets.keys`           | query    | this machine: the holder's keys by name, limits and use              |
| `secrets.stop`           | mutation | this machine: stop all use of the keys; only a person resumes        |

## Security

1. Values are never stored, logged, put in a span or an operation output; `test/sharing.test.ts` asserts a sentinel is
   absent from the run's answer, the audit, and every cell of the three tables.
   `test/owner-backend.test.ts` does the same for an owner-machine read, and a revoked grant fails the next read.
2. No transitive grants: the machine is the installation that signed the request, and federation refuses a forged hop.
3. Owner-rooted is the worker's own statement about who started the run: the grant already trusts that machine.
4. `secrets.run` answers the owner at that machine and the agents that run on it, like the calls of the key holder below.

## The key holder

A program of its own keeps keys that agents may use and never read. It is not started by notrecode, and without
`secret-sharing.keyHolder` (its socket file) `secrets.request` is refused with the setting to make. A person runs:

```sh
node plugins/secret-sharing/src/holder/holder-main.ts add --state <folder> --name TOKEN \
  --origin https://api.example.com --method GET --path '/v1/*'   # reads the key from standard input
node plugins/secret-sharing/src/holder/holder-main.ts serve --state <folder> --socket <file>
```

1. A key goes to one origin, with the methods and paths its list names (`*` is one segment) and at most `--per-minute`
   requests. DELETE cannot be allowed yet. An address written in another way (`//`, `%2f`, `..`, a user name) is refused.
2. The socket has no call that answers a key, adds one or ends a stop. Those are commands of the holder's own user.
3. The key is taken out of the answer in every spelling `src/holder/redact.ts` knows. A redirect, a packed answer, one
   that is not text and one over 1 MB are refused, because a part of the key could pass in them.
4. Each request is written down before it leaves, and each refusal with its reason: key, run, method, host, path without
   the query. What cannot be written down is not sent.
5. `secrets.stop` or the `stop` command stops all use, also after a restart, until a person runs `resume`.
6. `secrets.request`, `secrets.keys` and `secrets.stop` answer the owner at this machine and the agents that run on it. A
   paired device, also one named the owner's own, a client with its own token and another installation are refused.

What it does not do:

1. **It protects a key only when it runs as an OS user of its own.** Under the agents' user, a program there can open the
   holder's folder, end a stop or change the log. Under a user of its own it needs `serve --shared`, which lets programs
   of other users ask, and a folder for the socket that only the right ones can enter. It does not start on a folder or
   a key file that belongs to somebody else. An administrator can still read everything, so the wall holds only against
   a program that cannot become one.
2. Any program that may open the socket can make the requests a key allows. The run in the log is what the caller says.
3. The query and the body are not checked: give a key only paths whose every request is acceptable.
4. A service that answers the key in a spelling of its own (reversed, encrypted) gives it away.
5. A request on its way, or leaving in the same instant as a stop, still finishes. The rate starts again with the holder,
   and the log has no size limit.

## Not yet

Persistent grants for long-lived services (age at rest, slice 2) are a row in `plans/31-deferred.md`.

## Design: the Secrets page

One row per secret name with its store (GitHub's and Vercel's secrets lists), a "Shared with" column of chips, one per
machine and run kind (GitHub's access column, Vercel's target chips), an inline add/edit card instead of a modal, and ×
on a chip that previews the running processes it stops before confirming. A machine is its installation key, no second
credential (Infisical's machine identity). What none of them do: a grant is per run kind and only a person approves it
(an agent may propose), revoking ends live leases and stops the process holding one, and an offline owner machine is
waited for, never answered from a cache. Output is masked as `[redacted:ALIAS]`, also across chunk boundaries (`op run`).
